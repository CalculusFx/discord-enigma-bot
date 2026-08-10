import { Events, AuditLogEvent } from 'discord.js';
import config from '../config.js';
import { getGuardMode } from '../services/database.js';
import { report } from '../utils/errorReporter.js';

const CEO_ROLES = ['⁺₊✧ CEO ✧⁺₊', 'admin'];
const GUARD_REVERT_NOTICE = 'โหมดเฝ้ายามทำงานอยู่ ไม่สามารถย้ายบอทออกจากห้องนี้ได้';

// cooldown 4 วิ per user+action เพื่อกัน Discord fire event ซ้ำ (reconnect, mobile sync)
const ANNOUNCE_COOLDOWN_MS = 4000;
const recentAnnounces = new Map(); // `${userId}:${action}` → timestamp

function canAnnounce(userId, action) {
    const key = `${userId}:${action}`;
    const now = Date.now();
    const last = recentAnnounces.get(key);
    if (last && now - last < ANNOUNCE_COOLDOWN_MS) return false;
    recentAnnounces.set(key, now);
    // ล้าง entries เก่าเพื่อไม่ให้ Map โต
    if (recentAnnounces.size > 500) {
        for (const [k, t] of recentAnnounces) {
            if (now - t > 60000) recentAnnounces.delete(k);
        }
    }
    return true;
}

// โหมดเฝ้ายาม: ตรวจว่าบอทเองถูกย้าย/ตัดการเชื่อมต่อออกจากห้องที่ล็อกไว้หรือไม่
// ถ้าไม่ใช่ CEO/admin เป็นคนย้าย ให้กลับเข้าห้องเดิมทันทีพร้อมประกาศเสียง+log
async function handleGuardModeWatchdog(oldState, newState, client) {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    const guard = getGuardMode(guild.id);
    if (!guard?.enabled || !guard.channelId) return;

    // ยังอยู่ห้องที่ล็อกไว้ ไม่ต้องทำอะไร
    if (newState.channelId === guard.channelId) return;
    // ออกจากห้องอื่นที่ไม่ใช่ห้องที่ล็อกไว้ ไม่เกี่ยวกับโหมดเฝ้ายาม
    if (oldState.channelId !== guard.channelId) return;

    // ตรวจสอบว่าใครเป็นคนย้าย/ตัดบอท ผ่าน audit log (best-effort — Discord ไม่ระบุ target
    // ที่ชัดเจนสำหรับ MEMBER_MOVE เสมอไป จึงใช้ entry ล่าสุดภายในไม่กี่วินาทีเป็นตัวช่วยตัดสิน)
    let isAuthorized = false;
    try {
        const auditType = newState.channelId ? AuditLogEvent.MemberMove : AuditLogEvent.MemberDisconnect;
        const logs = await guild.fetchAuditLogs({ type: auditType, limit: 5 });
        const recent = logs.entries.find(e => Date.now() - e.createdTimestamp < 8000);
        if (recent?.executor) {
            const executorMember = await guild.members.fetch(recent.executor.id).catch(() => null);
            isAuthorized = executorMember?.roles?.cache?.some(r => CEO_ROLES.includes(r.name)) ?? false;
        }
    } catch (err) {
        console.warn('[GuardMode] Audit log check failed (ไม่มีสิทธิ์ View Audit Log หรือ error อื่น):', err?.message || err);
    }

    if (isAuthorized) {
        console.log('[GuardMode] บอทถูกย้ายโดย CEO/admin — อนุญาต');
        return;
    }

    // ไม่ได้รับอนุญาต — กลับเข้าห้องที่ล็อกไว้ทันที
    const guardChannel = guild.channels.cache.get(guard.channelId);
    if (!guardChannel) {
        report('warn', 'GuardMode', `ไม่พบห้องเฝ้ายาม (${guard.channelId}) ใน ${guild.name} — ไม่สามารถกลับเข้าห้องได้`);
        return;
    }

    try {
        // ใช้ speak() (ผ่านคิว) ไม่ใช่เรียก _playTTSOnce ตรงๆ เพื่อไม่ให้เสียงซ้อนกับ
        // ประกาศเข้า/ออกห้องอื่นที่กำลังเล่นอยู่ในคิวเดียวกัน
        await client.ttsService.speak(guardChannel, GUARD_REVERT_NOTICE);
    } catch (err) {
        console.error('[GuardMode] กลับเข้าห้องเฝ้ายามไม่สำเร็จ:', err?.message || err);
    }
    report('warn', 'GuardMode', `ตรวจพบการพยายามย้าย/ตัดบอทออกจากห้องเฝ้ายามใน "${guild.name}" — กลับเข้าห้องอัตโนมัติแล้ว (${GUARD_REVERT_NOTICE})`);
}

export default {
    name: Events.VoiceStateUpdate,
    async execute(oldState, newState, client) {
        const member = newState.member || oldState.member;
        if (!member) return;

        // บอทเองถูกย้าย/ตัดการเชื่อมต่อ — เช็คโหมดเฝ้ายามแยกจาก flow ประกาศเสียงปกติ
        if (member.id === client.user.id) {
            await handleGuardModeWatchdog(oldState, newState, client);
            return;
        }

        if (!config.tts.enabled) return;
        if (member.user.bot) return;

        const userId = member.user.id;
        const displayName = member.displayName || member.user.username;

        // User joined a voice channel
        if (!oldState.channelId && newState.channelId) {
            if (!canAnnounce(userId, 'join')) return;
            const channel = newState.channel;
            console.log('[VOICE] join event for', userId, 'displayName=', displayName, 'channel=', channel?.id);
            await client.ttsService.announceJoin(channel, displayName);
        }

        // User left a voice channel
        else if (oldState.channelId && !newState.channelId) {
            if (!canAnnounce(userId, 'leave')) return;
            const channel = oldState.channel;
            console.log('[VOICE] leave event for', userId, 'displayName=', displayName, 'channel=', channel?.id);
            await client.ttsService.announceLeave(channel, displayName);
        }

        // User moved between channels
        else if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
            if (!canAnnounce(userId, 'move')) return;
            const oldChannel = oldState.channel;
            const newChannel = newState.channel;
            console.log('[VOICE] move event for', userId, 'displayName=', displayName, 'from=', oldChannel?.id, 'to=', newChannel?.id);
            await client.ttsService.announceLeave(oldChannel, displayName);
            await client.ttsService.announceJoin(newChannel, displayName);
        }
    },
};
