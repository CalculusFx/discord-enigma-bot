import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import config from '../../config.js';

export default {
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('แสดงคำสั่งและฟีเจอร์ทั้งหมดของบอท'),

    async execute(interaction) {
        const embed = new EmbedBuilder()
            .setColor(config.colors.primary)
            .setTitle('📘 Enigma Bot — คู่มือการใช้งาน')
            .setDescription('รายการคำสั่งและฟีเจอร์ทั้งหมด')
            .addFields(
                {
                    name: '🎵 เพลง',
                    value: [
                        '`/play` — เล่นเพลงจาก YouTube / Spotify / SoundCloud / URL / playlist',
                        '`/queue` — ดูคิวเพลง (แบ่งหน้าได้)',
                        '`/nowplaying` — เพลงที่กำลังเล่นพร้อมแถบความคืบหน้า',
                        '`/skip` — ข้ามเพลงปัจจุบัน',
                        '`/pause` / `/resume` — พัก / เล่นต่อ',
                        '`/stop` — หยุดเพลงและล้างคิว',
                        '`/volume` — ปรับระดับเสียง (0–100)',
                        '`/loop` — วนเพลงนี้ / วนทั้งคิว / autoplay / ปิด',
                        '`/shuffle` — สุ่มลำดับเพลงในคิว',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '🔊 TTS (อ่านชื่อเข้า-ออกห้องเสียง)',
                    value: [
                        'บอทอ่านชื่อสมาชิกอัตโนมัติเมื่อเข้า/ออก/ย้ายห้องเสียง (หยุดเพลงชั่วคราวระหว่างประกาศ)',
                        '`/settings tts` • `/settings tts-language` — เปิด/ปิด หรือเปลี่ยนภาษา',
                        '`/tts-admin` — provider / rate limit / ล้าง cache',
                        '`/tts-status` — ดูสถานะ TTS',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '🛡️ ระบบกรองข้อความ',
                    value: [
                        'กรองคำหยาบ คำเหยียดเพศ/สีผิว/เชื้อชาติ/อายุ การพนัน ลิงก์ต้องห้าม spam — จับคำพิมพ์เลี่ยงได้ (เช่น เฬว, เ ล ว, n1gga)',
                        'ทำผิดซ้ำภายใน 24 ชม. นับรวมทุกประเภท: ครั้งที่ 3 ขึ้นไป timeout 10 → 20 → 40 นาที...',
                        '`/banword add|remove|list|test` 🔑 — เพิ่ม/ลบ/ทดสอบคำต้องห้ามเอง',
                        '`/moderation` 🔑 — logs, ประวัติผู้ใช้, บล็อกโดเมน, provider, admin logs',
                        '`/patterns` 🔑 — จัดการ pattern ที่เรียนรู้ + whitelist คำที่ถูกจับผิด',
                        '`/settings moderation` • `/settings log-channel` • `/settings view`',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '🤖 AI Chat',
                    value: [
                        '@mention บอทเพื่อคุยด้วย AI',
                        '`/chat enable|disable` 🔑 — เปิด/ปิดการตอบ (ทั้งหมดหรือแยกตาม role)',
                        '`/chat status` — ดูสถานะ',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '🎭 ยศ (Role)',
                    value: [
                        '`/rolelist` — รายการยศทั้งหมดในเซิร์ฟเวอร์',
                        '`/rolerequest` — ขอรับยศ (รอ CEO/admin/แม่บ้าน อนุมัติ)',
                        'การสร้าง role ใหม่ต้องรอ CEO อนุมัติ (ยกเว้น CEO/admin)',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '👑 ผู้ดูแล',
                    value: [
                        '`/selfcheck` — ตรวจสอบตัวเองของบอททุกระบบ (เพิ่ม `voice_test` เพื่อทดสอบพูดจริง)',
                        '`/restart` 🔑 — รีสตาร์ทบอทและเริ่มการทำงานใหม่',
                        '`/guardmode` 🔑 — ล็อกบอทไว้ห้องเสียงเดียวตลอด',
                        '`/announce` — ส่งประกาศ (embed) ไปห้องที่กำหนด',
                        '`/announce-restart` 🔑 — ให้บอทประกาศข้อความด้วยเสียง',
                        '`/dm` 🔑 — ส่งข้อความหาสมาชิกผ่านบอท',
                        '`/timeout set|remove` 🔑 — ทำให้สมาชิกหมดเวลา (1 นาที – 28 วัน) หรือยกเลิก',
                        '`/kick` 🔑 — ไล่สมาชิกออกพร้อมส่งข้อความแจ้ง',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '✨ อัตโนมัติ',
                    value: [
                        '📨 ต้อนรับสมาชิกใหม่พร้อมโจทย์คณิตระดับ ป.เอก',
                        '🚨 รายงาน error เข้าห้องประชุมซากุระ🌸 และรีสตาร์ทตัวเองเมื่อพังร้ายแรง',
                    ].join('\n'),
                    inline: false,
                },
                {
                    name: '⚙️ ทั่วไป',
                    value: [
                        '`/ping` — ทดสอบการตอบสนอง',
                        '`/help` — คู่มือนี้',
                        '`/invite` — ลิงก์เชิญบอท',
                        '🔑 = ต้องใส่รหัสผ่าน admin',
                    ].join('\n'),
                    inline: false,
                },
            )
            .setFooter({ text: 'Enigma Bot • Made with ❤️' })
            .setTimestamp();

        return interaction.reply({ embeds: [embed] });
    },
};
