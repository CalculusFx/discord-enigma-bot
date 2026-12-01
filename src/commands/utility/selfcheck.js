import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } from 'discord.js';
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { join } from 'path';
import { tmpdir } from 'os';
import { promises as fs } from 'fs';
import config from '../../config.js';
import {
    checkDataWritable, getGuardMode, isGuildModerationEnabled, isTtsEnabledForChannel,
    getCustomBannedWords, getModerationLogs,
} from '../../services/database.js';
import { checkBannedWords, getBuiltinWordCount } from '../../services/moderation/wordFilter.js';
import { YoutubeiExtractor } from 'discord-player-youtubei';

const require = createRequire(import.meta.url);
const LOG_CHANNEL_NAME = 'ห้องประชุมซากุระ🌸';
const OK = '✅', WARN = '⚠️', FAIL = '❌';

function timeout(promise, ms, label) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timeout (${ms}ms)`)), ms); }),
    ]).finally(() => clearTimeout(t));
}

// รันโปรแกรมภายนอก (yt-dlp / ffmpeg) เพื่อตรวจว่าติดตั้งอยู่จริง
function probeBinary(cmd, args) {
    return new Promise((resolve) => {
        let out = '';
        let done = false;
        const finish = (r) => { if (!done) { done = true; resolve(r); } };
        try {
            const p = spawn(cmd, args);
            const t = setTimeout(() => { try { p.kill(); } catch {} finish({ ok: false, info: 'timeout' }); }, 8000);
            p.stdout.on('data', d => { out += d.toString(); });
            p.on('error', err => { clearTimeout(t); finish({ ok: false, info: err.code || err.message }); });
            p.on('close', code => { clearTimeout(t); finish({ ok: code === 0, info: out.split('\n')[0].trim().slice(0, 60) || `exit ${code}` }); });
        } catch (err) {
            finish({ ok: false, info: err.message });
        }
    });
}

function ago(ts) {
    if (!ts) return 'ไม่เคย';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return `${s} วิที่แล้ว`;
    if (s < 3600) return `${Math.round(s / 60)} นาทีที่แล้ว`;
    if (s < 86400) return `${Math.round(s / 3600)} ชม.ที่แล้ว`;
    return `${Math.round(s / 86400)} วันที่แล้ว`;
}

function fmtUptime(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    return `${d ? `${d}ว ` : ''}${h}ชม ${m}น`;
}

export default {
    cooldown: 15,
    data: new SlashCommandBuilder()
        .setName('selfcheck')
        .setDescription('ตรวจสอบตัวเองของบอท: Discord, ฐานข้อมูล, ระบบกรอง, TTS, เพลง, สิทธิ์ต่างๆ')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addBooleanOption(o => o.setName('voice_test')
            .setDescription('ให้บอทเข้าห้องเสียงที่คุณอยู่แล้วพูดทดสอบจริง (ค่าเริ่มต้น: ไม่)')
            .setRequired(false)),

    async execute(interaction, client) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const guild = interaction.guild;
        const me = guild.members.me;
        let worst = 0; // 0 ok, 1 warn, 2 fail
        const mark = (level) => { worst = Math.max(worst, level); return [OK, WARN, FAIL][level]; };
        const sections = [];

        // ── 1. Discord ──
        {
            const ping = client.ws.ping;
            const lines = [
                `${mark(ping >= 0 && ping < 500 ? 0 : 1)} WebSocket ping: **${ping}ms**`,
                `${OK} Uptime: ${fmtUptime(process.uptime())} • ${client.guilds.cache.size} เซิร์ฟเวอร์`,
                `${OK} Memory: ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB • Node ${process.version}`,
            ];
            sections.push({ name: '🌐 Discord', value: lines.join('\n') });
        }

        // ── 2. ฐานข้อมูล ──
        {
            const w = checkDataWritable();
            const lines = [
                w.ok ? `${mark(0)} เขียนไฟล์ได้ (\`${w.dir}\`)` : `${mark(2)} เขียนไฟล์ไม่ได้: ${w.error}`,
                w.persistent
                    ? `${mark(0)} ใช้ DATA_DIR (ข้อมูลอยู่รอดหลังรีสตาร์ท)`
                    : `${mark(process.env.RAILWAY_ENVIRONMENT ? 1 : 0)} ไม่ได้ตั้ง DATA_DIR — บน Railway ข้อมูล/ตัวนับการละเมิดจะหายทุกครั้งที่รีสตาร์ท`,
                `${OK} Moderation logs: ${getModerationLogs(1000).length} รายการ`,
            ];
            sections.push({ name: '💾 ฐานข้อมูล', value: lines.join('\n') });
        }

        // ── 3. ระบบกรองข้อความ ──
        {
            const lines = [];
            const globalOn = config.moderation.enabled;
            const guildOn = isGuildModerationEnabled(guild.id);
            lines.push(globalOn && guildOn
                ? `${mark(0)} เปิดใช้งาน (provider: ${client.moderationService?.provider || config.moderation.provider})`
                : `${mark(1)} ปิดอยู่ (${!globalOn ? 'MODERATION_ENABLED ไม่ใช่ true' : 'ปิดใน /settings moderation'})`);

            // self-test ตัวกรองคำ: ต้องจับคำพิมพ์เลี่ยงได้ และต้องไม่จับข้อความปกติ
            const mustHit = ['เฬว', 'เ ล ว', 'ค.ว.ย', 'f u c k', 'n1gga', 'ไอ้ดำ'];
            const mustPass = ['ทะเล วันนี้สวย', 'ซื้อหีบมาใหม่', 'เที่ยวเชียงใหม่', 'สีดำสวยดี'];
            const missed = mustHit.filter(t => !checkBannedWords(t));
            const falsePos = mustPass.filter(t => checkBannedWords(t));
            lines.push(missed.length === 0 && falsePos.length === 0
                ? `${mark(0)} ตัวกรองคำผ่าน self-test (${mustHit.length + mustPass.length} เคส)`
                : `${mark(2)} ตัวกรองคำผิดพลาด — จับไม่ได้: ${missed.join(', ') || '-'} | จับผิด: ${falsePos.join(', ') || '-'}`);
            try {
                const r = await timeout(client.moderationService.checkMessage('สวัสดีครับทุกคน', guild.id), 10000, 'checkMessage');
                lines.push(r && !r.isViolation ? `${mark(0)} checkMessage ทำงานปกติ` : `${mark(1)} checkMessage ตีข้อความปกติว่าผิด: ${r?.reason}`);
            } catch (err) {
                lines.push(`${mark(2)} checkMessage error: ${err.message}`);
            }
            lines.push(`${OK} คำต้องห้ามในตัว ${getBuiltinWordCount()} คำ • เพิ่มเอง ${getCustomBannedWords().length} คำ`);
            sections.push({ name: '🛡️ ระบบกรองข้อความ', value: lines.join('\n') });
        }

        // ── 4. TTS / เสียง ──
        let voiceTarget = null;
        {
            const lines = [];
            const tts = client.ttsService;
            const d = tts?.getDiagnostics?.() || {};
            lines.push(config.tts.enabled
                ? `${mark(0)} TTS_ENABLED=true`
                : `${mark(1)} TTS ปิดอยู่ (TTS_ENABLED ไม่ใช่ true) — บอทจะไม่อ่านชื่อคนเข้า/ออกห้อง`);

            try { require('@snazzah/davey'); lines.push(`${mark(0)} DAVE voice encryption พร้อม`); }
            catch { lines.push(`${mark(2)} โหลด @snazzah/davey ไม่ได้ — Discord บังคับใช้ DAVE จึงเข้าห้องเสียงไม่ได้`); }

            lines.push(`${d.processing ? mark(d.queued > 3 ? 1 : 0) : OK} คิว: ${d.processing ? 'กำลังทำงาน' : 'ว่าง'} • ค้างอยู่ ${d.queued ?? 0} รายการ`);
            lines.push(`${OK} พูดสำเร็จล่าสุด: ${ago(d.lastSuccessAt)} (รวม ${d.spoken ?? 0} ครั้งตั้งแต่เริ่ม)`);
            if (d.lastError) {
                const recent = d.lastErrorAt && Date.now() - d.lastErrorAt < 30 * 60 * 1000;
                lines.push(`${mark(recent ? 1 : 0)} error ล่าสุด (${ago(d.lastErrorAt)}): ${String(d.lastError).slice(0, 120)}`);
            }
            for (const c of (d.connections || []).slice(0, 3)) {
                lines.push(`${mark(c.status === 'ready' ? 0 : 1)} การเชื่อมต่อ <#${c.channelId}>: ${c.status}`);
            }

            // ทดสอบสร้างเสียง gTTS จริง (ไม่เข้าห้อง)
            const probe = join(tmpdir(), `selfcheck_${Date.now()}.mp3`);
            try {
                const t0 = Date.now();
                await timeout(tts.generateGoogleTTS('ทดสอบ', probe), 15000, 'gTTS');
                const size = (await fs.stat(probe)).size;
                lines.push(size > 0 ? `${mark(0)} สร้างเสียง gTTS ได้ (${Date.now() - t0}ms)` : `${mark(2)} gTTS ได้ไฟล์ว่าง`);
            } catch (err) {
                lines.push(`${mark(2)} สร้างเสียง gTTS ไม่ได้: ${err.message}`);
            } finally {
                fs.unlink(probe).catch(() => {});
            }
            lines.push(`${config.openai.apiKey ? OK : WARN} OpenAI key: ${config.openai.apiKey ? 'มี' : 'ไม่มี (ใช้ gTTS อย่างเดียว)'}`);

            // ห้องเสียงที่ใช้ตรวจสิทธิ์: ห้องเฝ้ายาม > ห้องที่ผู้สั่งอยู่
            const guard = getGuardMode(guild.id);
            voiceTarget = (guard?.enabled && guild.channels.cache.get(guard.channelId)) || interaction.member?.voice?.channel || null;
            if (voiceTarget) {
                const perms = voiceTarget.permissionsFor(me);
                const missing = ['ViewChannel', 'Connect', 'Speak'].filter(p => !perms?.has(p));
                lines.push(missing.length
                    ? `${mark(2)} ขาดสิทธิ์ในห้อง <#${voiceTarget.id}>: ${missing.join(', ')}`
                    : `${mark(0)} มีสิทธิ์เข้า/พูดในห้อง <#${voiceTarget.id}>`);
                if (!isTtsEnabledForChannel(guild.id, voiceTarget.id)) lines.push(`${mark(1)} TTS ถูกปิดสำหรับห้อง/เซิร์ฟเวอร์นี้ใน /settings`);
            }
            if (guard?.enabled) {
                const inGuard = me.voice?.channelId === guard.channelId;
                lines.push(`${mark(inGuard ? 0 : 1)} โหมดเฝ้ายาม: เปิด (<#${guard.channelId}>) • บอท${inGuard ? 'อยู่ในห้อง' : 'ไม่ได้อยู่ในห้อง'}`);
            }

            // ทดสอบพูดจริง (ถ้าขอ)
            if (interaction.options.getBoolean('voice_test')) {
                const target = interaction.member?.voice?.channel;
                if (!target) {
                    lines.push(`${mark(1)} voice_test: คุณต้องอยู่ในห้องเสียงก่อน`);
                } else {
                    const before = tts.diag?.spoken ?? 0;
                    try {
                        await timeout(tts.speakAndWait(target, 'ทดสอบระบบเสียง หนึ่ง สอง สาม'), 60000, 'voice test');
                        const spoke = (tts.diag?.spoken ?? 0) > before;
                        lines.push(spoke
                            ? `${mark(0)} voice_test: พูดในห้อง <#${target.id}> สำเร็จ`
                            : `${mark(2)} voice_test: ไม่สำเร็จ — ${tts.diag?.lastError || 'ไม่ทราบสาเหตุ (ดู log)'}`);
                    } catch (err) {
                        lines.push(`${mark(2)} voice_test: ${err.message}`);
                    }
                }
            }
            sections.push({ name: '🔊 TTS / เสียง', value: lines.join('\n').slice(0, 1024) });
        }

        // ── 5. เพลง ──
        {
            const ytdlpBin = process.env.YOUTUBE_DL_DIR ? join(process.env.YOUTUBE_DL_DIR, 'yt-dlp') : 'yt-dlp';
            const [ytdlp, ffmpeg] = await Promise.all([probeBinary(ytdlpBin, ['--version']), probeBinary('ffmpeg', ['-version'])]);
            const extractors = client.player?.extractors?.store?.size;
            const lines = [
                `${mark(ytdlp.ok ? 0 : 1)} yt-dlp: ${ytdlp.info}`,
                `${mark(ffmpeg.ok ? 0 : 1)} ffmpeg: ${ffmpeg.info}`,
                `${mark(extractors > 0 ? 0 : 2)} discord-player extractors: ${extractors ?? 'ไม่ทราบ'}`,
            ];
            const hasYoutube = client.player?.extractors?.store?.some?.(e => e instanceof YoutubeiExtractor);
            lines.push(hasYoutube
                ? `${mark(0)} YouTube extractor พร้อม`
                : `${mark(1)} YouTube extractor ไม่ทำงาน (ดู log "[Extractor]") — ลิงก์ YouTube จะใช้ yt-dlp สำรอง`);
            sections.push({ name: '🎵 เพลง', value: lines.join('\n') });
        }

        // ── 6. สิทธิ์ของบอท + ห้อง log ──
        {
            const need = {
                ModerateMembers: 'timeout คนทำผิด', ManageMessages: 'ลบข้อความ', ViewAuditLog: 'โหมดเฝ้ายาม/อนุมัติ role',
                ManageRoles: 'อนุมัติ role', KickMembers: '/kick', SendMessages: 'ส่งข้อความ',
            };
            const missing = Object.entries(need).filter(([p]) => !me.permissions.has(p));
            const lines = [missing.length
                ? `${mark(1)} ขาดสิทธิ์: ${missing.map(([p, why]) => `${p} (${why})`).join(', ')}`
                : `${mark(0)} มีสิทธิ์ที่จำเป็นครบ`];
            const logCh = guild.channels.cache.find(c => c.name === LOG_CHANNEL_NAME && c.isTextBased?.());
            lines.push(logCh
                ? `${mark(logCh.permissionsFor(me)?.has('SendMessages') ? 0 : 1)} ห้อง log <#${logCh.id}>`
                : `${mark(1)} ไม่พบห้อง "${LOG_CHANNEL_NAME}" (รายงาน error/อนุมัติจะไม่ถูกส่ง)`);
            if (config.admin.password === 'adminenigma123') lines.push(`${mark(1)} ยังใช้รหัส admin ค่าเริ่มต้น — ตั้ง ADMIN_PASSWORD ใหม่`);
            sections.push({ name: '🔐 สิทธิ์ & การตั้งค่า', value: lines.join('\n') });
        }

        const color = [config.colors.success, config.colors.warning, config.colors.error][worst];
        const summary = ['ทุกระบบทำงานปกติ', 'ทำงานได้ แต่มีบางจุดควรตรวจสอบ', 'พบปัญหาที่ต้องแก้ไข'][worst];
        const embed = new EmbedBuilder()
            .setColor(color)
            .setTitle(`${[OK, WARN, FAIL][worst]} ผลตรวจสอบตัวเอง — ${summary}`)
            .addFields(sections.map(s => ({ name: s.name, value: s.value.slice(0, 1024) || '-' })))
            .setTimestamp();
        return interaction.editReply({ embeds: [embed] });
    },
};
