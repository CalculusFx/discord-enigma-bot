import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { report } from './errorReporter.js';
import { isAnyGuardModeActive } from '../services/database.js';

const SAKURA_LOG_CHANNEL = 'ห้องประชุมซากุระ🌸';
const CEO_ROLES = ['⁺₊✧ CEO ✧⁺₊', 'admin'];
const RESTART_ANNOUNCE_TEXT = 'ตรวจพบการทำงานผิดปกติของระบบ กำลังรีสตาร์ทเพื่อแก้ไข กรุณารอสักครู่';
const RESTART_NOTIFY_TIMEOUT_MS = 15000;

let _client = null;
let isRestarting = false;
let pendingApproval = null; // { source, err, token }

export function setRestartClient(client) {
    _client = client;
}

async function findLogChannel() {
    if (!_client) return null;
    for (const guild of _client.guilds.cache.values()) {
        const ch = guild.channels.cache.find(c => c.name === SAKURA_LOG_CHANNEL && c.isTextBased?.());
        if (ch) return ch;
    }
    return null;
}

async function doRestart(source, err, { level = 'error', announceText = RESTART_ANNOUNCE_TEXT } = {}) {
    if (isRestarting) return;
    isRestarting = true;

    if (level === 'error') console.error(`[FATAL] ${source}:`, err);
    else console.log(`[Restart] ${source}: ${err?.message || err}`);

    const notify = async () => {
        await report(level, source, err, { 'การดำเนินการ': '🔄 กำลังรีสตาร์ทระบบทั้งหมด' }).catch(() => {});

        try {
            const voiceChannels = _client.guilds.cache
                .map(g => g.members.me?.voice?.channel)
                .filter(Boolean);
            // speakAndWait() เข้าคิวเหมือน speak() ปกติ (กันเสียงซ้อนกับประกาศอื่นในห้องเดียวกัน)
            // แต่ resolve ก็ต่อเมื่อเล่นจบจริง เพื่อให้แน่ใจว่าประกาศเล่นจบก่อน process.exit()
            await Promise.allSettled(
                voiceChannels.map(ch => _client.ttsService.speakAndWait(ch, announceText))
            );
        } catch (ttsErr) {
            console.error('[AutoRestart] TTS announce failed:', ttsErr?.message || ttsErr);
        }
    };

    // กันไม่ให้ค้างรอ notify นานเกินไปจนไม่ยอมรีสตาร์ทสักที
    await Promise.race([
        notify(),
        new Promise(resolve => setTimeout(resolve, RESTART_NOTIFY_TIMEOUT_MS)),
    ]);

    console.error(`[AutoRestart] Restarting process due to: ${source}`);
    try { _client?.destroy(); } catch {}
    // exit code ต้องไม่ใช่ 0 — Railway (restartPolicyType: ON_FAILURE) จะสั่งรันโปรเซสใหม่ให้เฉพาะตอน exit แบบ error
    process.exit(1);
}

export function isRestartInProgress() {
    return isRestarting;
}

/**
 * รีสตาร์ทโดยผู้ดูแล (คำสั่ง /restart) — ไม่ต้องรออนุมัติแม้โหมดเฝ้ายามทำงานอยู่ เพราะผู้ดูแลสั่งเองโดยตรง
 */
export async function manualRestart(requestedBy, reason = '') {
    const msg = `รีสตาร์ทโดยผู้ดูแล ${requestedBy}${reason ? ` — ${reason}` : ''}`;
    await doRestart('ManualRestart', msg, {
        level: 'info',
        announceText: 'ผู้ดูแลสั่งรีสตาร์ทระบบ บอทจะกลับมาในอีกสักครู่',
    });
}

async function requestApproval(source, err) {
    if (pendingApproval) return; // มีคำขออนุมัติค้างอยู่แล้ว ไม่ต้องขอซ้ำ
    const token = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    pendingApproval = { source, err, token };

    const embed = new EmbedBuilder()
        .setColor(0xED4245)
        .setTitle('🚨 ตรวจพบข้อผิดพลาดร้ายแรง — รอการอนุมัติก่อนรีสตาร์ท')
        .setDescription(
            `โหมดเฝ้ายามกำลังทำงานอยู่ ระบบจึงจะ**ไม่รีสตาร์ทอัตโนมัติ** ต้องรอผู้ดูแล/CEO กดอนุมัติก่อน\n\n` +
            `\`\`\`${String(err?.message || err).slice(0, 1000)}\`\`\``
        )
        .addFields({ name: 'แหล่งที่มา', value: source, inline: true })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`restart_approve:${token}`).setLabel('อนุมัติให้รีสตาร์ท').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`restart_reject:${token}`).setLabel('ปฏิเสธ').setStyle(ButtonStyle.Secondary),
    );

    console.error(`[AutoRestart] Guard mode active — holding restart for approval (${source})`);

    try {
        const ch = await findLogChannel();
        if (ch) await ch.send({ embeds: [embed], components: [row] });
    } catch (e) {
        console.error('[AutoRestart] Failed to post approval request:', e?.message || e);
    }
}

/**
 * เรียกเมื่อเจอ error ระดับร้ายแรง (uncaughtException / unhandledRejection)
 * ถ้าไม่มี guild ไหนเปิดโหมดเฝ้ายามอยู่ → แจ้งเตือน + รีสตาร์ททันที
 * ถ้ามี guild ที่เปิดโหมดเฝ้ายามอยู่ → ขออนุมัติที่ห้องประชุมก่อน ไม่รีสตาร์ทเอง
 */
export async function triggerFatalError(source, err) {
    if (isRestarting || pendingApproval) return;

    if (isAnyGuardModeActive()) {
        await requestApproval(source, err);
        return;
    }

    await doRestart(source, err);
}

/**
 * เรียกจาก interactionCreate.js เมื่อมีคนกดปุ่ม restart_approve / restart_reject
 */
export async function handleRestartDecision(interaction) {
    const [action, token] = interaction.customId.split(':');

    if (!pendingApproval || pendingApproval.token !== token) {
        return interaction.reply({ content: '⚠️ คำขอนี้หมดอายุหรือถูกดำเนินการไปแล้ว', flags: MessageFlags.Ephemeral });
    }

    const isCEO = interaction.member?.roles?.cache?.some(r => CEO_ROLES.includes(r.name)) ?? false;
    if (!isCEO) {
        return interaction.reply({ content: '❌ เฉพาะผู้ดูแล/CEO เท่านั้นที่อนุมัติได้ (โหมดนี้ทำงานอยู่)', flags: MessageFlags.Ephemeral });
    }

    const { source, err } = pendingApproval;

    if (action === 'restart_approve') {
        pendingApproval = null;
        await interaction.update({ content: `✅ อนุมัติให้รีสตาร์ทโดย ${interaction.user.tag} กำลังดำเนินการ...`, embeds: [], components: [] });
        await doRestart(source, err);
    } else {
        pendingApproval = null;
        await interaction.update({ content: `🚫 ปฏิเสธการรีสตาร์ทโดย ${interaction.user.tag} — ระบบจะทำงานต่อในสถานะปัจจุบัน`, embeds: [], components: [] });
        report('warn', source, `ปฏิเสธการรีสตาร์ท (โหมดเฝ้ายามทำงานอยู่) โดย ${interaction.user.tag}`);
    }
}
