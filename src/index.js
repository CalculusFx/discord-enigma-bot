// Apply timer clamp polyfill early to avoid Node TimeoutNegativeWarning from negative timeouts
import './polyfills/timerClamp.js';

// Auto-detect yt-dlp path so youtube-dl-exec finds it on any platform (Railway/Linux/macOS)
if (!process.env.YOUTUBE_DL_DIR) {
    try {
        const { execSync } = await import('child_process');
        const ytdlpPath = execSync('which yt-dlp 2>/dev/null || command -v yt-dlp 2>/dev/null').toString().trim();
        if (ytdlpPath) {
            const { dirname } = await import('path');
            process.env.YOUTUBE_DL_DIR = dirname(ytdlpPath);
            console.log('[yt-dlp] Auto-detected path:', process.env.YOUTUBE_DL_DIR);
        }
    } catch { console.warn('[yt-dlp] Could not auto-detect path, using default'); }
}

// CRITICAL: Import encryption libraries BEFORE discord.js
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import '@discord-player/ffmpeg';

// Force load all encryption libraries
try { require('sodium-native'); } catch(e) {}
try { require('libsodium-wrappers'); } catch(e) {}
try { require('@stablelib/xchacha20poly1305'); } catch(e) {}
try { require('@noble/ciphers/chacha'); } catch(e) {}
try { require('@noble/ciphers/webcrypto'); } catch(e) {}
try { require('tweetnacl'); } catch(e) {}

import { Client, Collection, Events, GatewayIntentBits, Partials } from 'discord.js';
import { Player } from 'discord-player';
import { YoutubeiExtractor } from 'discord-player-youtubei';
import { DefaultExtractors } from '@discord-player/extractor';
import { readdirSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import config from './config.js';
import { initDatabase, getGuardMode } from './services/database.js';
import { ModerationService } from './services/moderation/moderationService.js';
import { TTSService } from './services/tts/ttsService.js';
import { setReporterClient, report } from './utils/errorReporter.js';
import { setRestartClient, triggerFatalError } from './utils/autoRestart.js';
import dotenv from 'dotenv';
dotenv.config();


const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Create Discord client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
    ],
    partials: [Partials.Message, Partials.Channel],
});

// Initialize collections
client.commands = new Collection();
client.cooldowns = new Collection();

client.on('error', err => report('error', 'DiscordClient', err));
client.on('warn', msg => report('warn', 'DiscordClient', msg));

// Initialize services
client.moderationService = new ModerationService();
// provide client reference for moderation notifications
if (client.moderationService && typeof client.moderationService.setClient === 'function') {
    client.moderationService.setClient(client);
}
client.ttsService = new TTSService();

// Initialize music player (v7)
const player = new Player(client, {
    skipFFmpeg: false,
    ytdlOptions: {
        quality: 'highestaudio',
        highWaterMark: 1 << 25,
    },
});

// ถ้าไม่มี listener 'error' discord-player จะ console.error ทั้ง object (dump ยาวหลายร้อยบรรทัดใน log)
// และไม่เห็น error จริง — จึงสรุปเป็นบรรทัดเดียวแทน
player.extractors.on('error', (_ctx, extractor, err) => {
    const name = extractor?.constructor?.identifier || extractor?.identifier || 'unknown';
    console.error(`[Extractor] ${name} failed:`, err?.message || err);
    report('warn', `Extractor:${name}`, err instanceof Error ? err : String(err)).catch(() => {});
});

// YouTube extractor ต้องเชื่อมต่อ YouTube ตอนเริ่ม ซึ่งบางครั้งล้มเหลว (YouTube บล็อก IP ของ datacenter ชั่วคราว)
// จึงลองใหม่เป็นระยะแทนที่จะไม่มี YouTube ไปตลอดจนกว่าจะรีสตาร์ท
async function registerYoutube(attempt = 1) {
    const ext = await player.extractors.register(YoutubeiExtractor, { useYoutubeDL: true }).catch(() => null);
    if (ext) {
        console.log(`✅ YouTube extractor ready${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
        return;
    }
    if (attempt >= 5) {
        console.error('[Extractor] YouTube extractor unavailable after 5 attempts — /play will use fallback sources');
        return;
    }
    const delay = Math.min(30000 * 2 ** (attempt - 1), 300000);
    console.warn(`[Extractor] retrying YouTube extractor in ${delay / 1000}s`);
    setTimeout(() => registerYoutube(attempt + 1), delay).unref?.();
}

await registerYoutube();
await player.extractors.loadMulti(DefaultExtractors);

client.player = player;

// Load commands
async function loadCommands() {
    const commandsPath = join(__dirname, 'commands');
    const commandFolders = readdirSync(commandsPath).filter(item => {
        const fullPath = join(commandsPath, item);
        const stat = statSync(fullPath);
        return stat.isDirectory();
    });

    for (const folder of commandFolders) {
        const folderPath = join(commandsPath, folder);
        const commandFiles = readdirSync(folderPath).filter(file => file.endsWith('.js'));
        
        for (const file of commandFiles) {
            const filePath = join(folderPath, file);
            const command = await import(filePath);
            
            if ('data' in command.default && 'execute' in command.default) {
                client.commands.set(command.default.data.name, command.default);
                console.log(`✅ Loaded command: ${command.default.data.name}`);
            } else {
                console.log(`⚠️ Command at ${filePath} is missing required properties`);
            }
        }
    }
}

// Load events
async function loadEvents() {
    const eventsPath = join(__dirname, 'events');
    const eventFiles = readdirSync(eventsPath).filter(file => file.endsWith('.js'));

    for (const file of eventFiles) {
        const filePath = join(eventsPath, file);
        const event = await import(filePath);

        // ครอบ execute ไว้เสมอ: ถ้า handler โยน error/promise reject ออกมา
        // จะได้แค่ log + รายงาน แทนที่จะกลายเป็น unhandledRejection แล้วทำให้บอทรีสตาร์ททั้งตัว
        const handler = (...args) => {
            Promise.resolve()
                .then(() => event.default.execute(...args, client))
                .catch(err => {
                    console.error(`[Event:${event.default.name}] handler error:`, err);
                    report('error', `Event:${event.default.name}`, err);
                });
        };

        if (event.default.once) {
            client.once(event.default.name, handler);
        } else {
            client.on(event.default.name, handler);
        }
        console.log(`✅ Loaded event: ${event.default.name}`);
    }
}

// ส่งข้อความไปห้องที่สั่งเพลง — ห้าม throw (เช่นบอทไม่มีสิทธิ์ส่งข้อความ/ห้องถูกลบ)
function safeSend(queue, payload) {
    const channel = queue?.metadata?.channel;
    if (!channel?.send) return;
    channel.send(payload).catch(err => console.warn('[Player] Failed to send message:', err?.message || err));
}

// Player events
player.events.on('playerStart', (queue, track) => {
    const embed = {
        color: config.colors.music,
        title: '🎵 กำลังเล่น',
        description: `**[${track.title}](${track.url})**`,
        thumbnail: { url: track.thumbnail },
        fields: [
            { name: 'ระยะเวลา', value: track.duration || '-', inline: true },
            { name: 'ขอโดย', value: track.requestedBy?.toString() || 'Unknown', inline: true },
        ],
    };
    safeSend(queue, { embeds: [embed] });
});

player.events.on('audioTrackAdd', (queue, track) => {
    if (queue.tracks.size > 0) {
        safeSend(queue, `✅ เพิ่ม **${track.title}** ในคิวแล้ว (ลำดับที่ ${queue.tracks.size})`);
    }
});

player.events.on('emptyQueue', (queue) => {
    safeSend(queue, '🎵 คิวเพลงหมดแล้ว');
});

player.events.on('error', (queue, error) => {
    console.error('❌ PLAYER ERROR:', error?.message || error);
    report('error', 'PlayerError', error, {
        'Guild': queue?.guild?.name ?? '-',
        'Track': queue?.currentTrack?.title ?? '-',
    });
    safeSend(queue, `❌ เกิดข้อผิดพลาด: ${error?.message || error}`);
});

player.events.on('playerError', (queue, error) => {
    console.error('❌ PLAYER ERROR (playerError):', error?.message || error);
    report('error', 'PlayerError', error, {
        'Guild': queue?.guild?.name ?? '-',
        'Track': queue?.currentTrack?.title ?? '-',
    });
    safeSend(queue, `❌ เกิดข้อผิดพลาดในการเล่นเพลง: ${error?.message || error}`);
});

// log debug ของ player เฉพาะเมื่อเปิด PLAYER_DEBUG=true (ปกติจะ spam log มากจนหา error จริงไม่เจอ)
if (process.env.PLAYER_DEBUG === 'true') {
    player.events.on('debug', (queue, message) => {
        console.log(`[Player Debug]: ${message}`);
    });
}

player.events.on('connection', (queue) => {
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('✅ VOICE CONNECTION ESTABLISHED:');
    console.log('Guild:', queue.guild?.name);
    console.log('Channel:', queue.channel?.name);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
});

player.events.on('disconnect', (queue) => {
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('🔌 VOICE DISCONNECTED:');
    console.log('Guild:', queue.guild?.name);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
});

// เมื่อเจอ error ระดับร้ายแรง (uncaught) ให้แจ้งเตือนทั้งข้อความและเสียงแล้วรีสตาร์ทตัวโปรเซสทั้งหมด
// (ยกเว้นถ้าโหมดเฝ้ายามทำงานอยู่ — จะรอการอนุมัติจากผู้ดูแล/CEO ที่ห้องประชุมก่อน ดู utils/autoRestart.js)
// Railway (restartPolicyType: ON_FAILURE ใน railway.json) จะเป็นคนสั่งรันโปรเซสใหม่ให้อัตโนมัติหลัง exit(1)
process.on('uncaughtException', err => {
    triggerFatalError('UncaughtException', err);
});

// promise ที่ reject โดยไม่มีใคร catch ส่วนใหญ่เป็น error ชั่วคราว (เช่น Discord API/network สะดุด,
// ส่งข้อความไม่สำเร็จ) ไม่ได้ทำให้ state ของ process เสีย — จึงแค่ log + รายงาน ไม่ต้องรีสตาร์ททั้งบอท
// (เดิมรีสตาร์ททุกครั้ง ทำให้เพลง/การเชื่อมต่อเสียงหลุดบ่อยโดยไม่จำเป็น)
process.on('unhandledRejection', reason => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    console.error('[UnhandledRejection]', err);
    report('error', 'UnhandledRejection', err).catch(() => {});
});

// Railway ส่ง SIGTERM ตอน redeploy — ปิดการเชื่อมต่อให้เรียบร้อยก่อนออก
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`[Shutdown] Received ${signal}, closing connections...`);
        try { client.destroy(); } catch {}
        setTimeout(() => process.exit(0), 1000);
    });
}

// โหมดเฝ้ายาม: ถ้า guild ไหนเปิดไว้ก่อน restart/deploy ให้บอทกลับเข้าห้องที่ล็อกไว้ทันทีตอนออนไลน์
async function rejoinGuardChannels() {
    for (const guild of client.guilds.cache.values()) {
        try {
            const guard = getGuardMode(guild.id);
            if (!guard?.enabled || !guard.channelId) continue;
            const channel = guild.channels.cache.get(guard.channelId);
            if (!channel) continue;
            // ใช้ speak() (ผ่านคิว) เพื่อไม่ให้เสียงซ้อนกับประกาศอื่นที่อาจเข้าคิวมาพร้อมกัน
            await client.ttsService.speak(channel, 'ระบบกลับมาออนไลน์แล้ว โหมดเฝ้ายามยังทำงานอยู่');
            console.log(`[GuardMode] Rejoined guard channel in ${guild.name}`);
        } catch (err) {
            console.error(`[GuardMode] Failed to rejoin guard channel for guild ${guild.id}:`, err?.message || err);
        }
    }
}

// Initialize and start
async function start() {
    try {
        await initDatabase();
        console.log('✅ Database initialized');

        await loadCommands();
        await loadEvents();

        setReporterClient(client);
        setRestartClient(client);

        // client.login() resolve ก่อนที่ guild cache จะพร้อม — ต้องรอ ClientReady ก่อนค่อยกลับเข้าห้องเฝ้ายาม
        client.once(Events.ClientReady, () => {
            rejoinGuardChannels().catch(err => console.error('[GuardMode] rejoin failed:', err?.message || err));
        });

        if (!config.token) throw new Error('DISCORD_TOKEN is not set');
        await client.login(config.token);
    } catch (error) {
        console.error('Failed to start bot:', error);
        process.exit(1);
    }
}

start();
