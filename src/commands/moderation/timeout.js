import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import config from '../../config.js';
import { checkAdminPassword } from '../../utils/adminAuth.js';
import { addAdminLog } from '../../services/database.js';

const LOG_CHANNEL_NAME = 'ห้องประชุมซากุระ🌸';
const MAX_MINUTES = 28 * 24 * 60; // Discord จำกัด timeout สูงสุด 28 วัน

const DURATIONS = [
    { name: '1 นาที', value: 1 },
    { name: '5 นาที', value: 5 },
    { name: '10 นาที', value: 10 },
    { name: '30 นาที', value: 30 },
    { name: '1 ชั่วโมง', value: 60 },
    { name: '6 ชั่วโมง', value: 360 },
    { name: '12 ชั่วโมง', value: 720 },
    { name: '1 วัน', value: 1440 },
    { name: '3 วัน', value: 4320 },
    { name: '7 วัน', value: 10080 },
    { name: '28 วัน (สูงสุด)', value: MAX_MINUTES },
];

function formatMinutes(min) {
    const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
    return [d && `${d} วัน`, h && `${h} ชั่วโมง`, m && `${m} นาที`].filter(Boolean).join(' ') || '0 นาที';
}

function thaiNow() {
    const now = new Date();
    return {
        date: now.toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' }),
        time: now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
}

async function sendLog(guild, embed) {
    try {
        const ch = guild.channels.cache.find(c => c.name === LOG_CHANNEL_NAME && c.isTextBased?.());
        if (ch) await ch.send({ embeds: [embed] });
    } catch (err) {
        console.error('[Timeout] ไม่สามารถส่ง log ไปที่ห้องประชุมซากุระ🌸:', err?.message || err);
    }
}

export default {
    data: new SlashCommandBuilder()
        .setName('timeout')
        .setDescription('สั่งหมดเวลา (timeout) สมาชิก — พิมพ์/พูด/เข้าห้องเสียงไม่ได้ชั่วคราว (ต้องใส่รหัส)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand(sc => sc
            .setName('set')
            .setDescription('ทำให้สมาชิกหมดเวลาตามระยะที่กำหนด')
            .addUserOption(o => o.setName('user').setDescription('สมาชิกที่ต้องการ timeout').setRequired(true))
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true))
            .addIntegerOption(o => o.setName('duration').setDescription('ระยะเวลา (เลือกจากรายการ)').setRequired(false)
                .addChoices(...DURATIONS))
            .addIntegerOption(o => o.setName('minutes').setDescription('หรือกำหนดเองเป็นนาที (1–40320) — ใช้แทน duration')
                .setRequired(false).setMinValue(1).setMaxValue(MAX_MINUTES))
            .addStringOption(o => o.setName('reason').setDescription('เหตุผล (แจ้งผู้ถูก timeout และบันทึก log)').setRequired(false).setMaxLength(500)))
        .addSubcommand(sc => sc
            .setName('remove')
            .setDescription('ยกเลิก timeout ให้สมาชิก')
            .addUserOption(o => o.setName('user').setDescription('สมาชิกที่ต้องการยกเลิก timeout').setRequired(true))
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true))
            .addStringOption(o => o.setName('reason').setDescription('เหตุผล').setRequired(false).setMaxLength(500))),

    async execute(interaction) {
        if (!checkAdminPassword(interaction.options.getString('password'))) {
            return interaction.reply({ content: '❌ รหัสผ่านไม่ถูกต้อง', flags: MessageFlags.Ephemeral });
        }

        const sub = interaction.options.getSubcommand();
        const targetUser = interaction.options.getUser('user');
        const reason = interaction.options.getString('reason') || 'ไม่ระบุเหตุผล';
        const guild = interaction.guild;

        const member = guild.members.cache.get(targetUser.id)
            ?? await guild.members.fetch(targetUser.id).catch(() => null);
        if (!member) {
            return interaction.reply({ content: '❌ ไม่พบสมาชิกนี้ในเซิร์ฟเวอร์', flags: MessageFlags.Ephemeral });
        }
        if (targetUser.id === interaction.user.id) {
            return interaction.reply({ content: '❌ ไม่สามารถ timeout ตัวเองได้', flags: MessageFlags.Ephemeral });
        }
        if (targetUser.id === interaction.client.user.id) {
            return interaction.reply({ content: '❌ ไม่สามารถ timeout บอทได้', flags: MessageFlags.Ephemeral });
        }
        if (!member.moderatable) {
            return interaction.reply({
                content: '❌ บอทไม่สามารถ timeout สมาชิกคนนี้ได้ (ยศสูงกว่า/เท่ากับบอท, เป็นเจ้าของเซิร์ฟเวอร์ หรือบอทขาดสิทธิ์ Moderate Members)',
                flags: MessageFlags.Ephemeral,
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { date, time } = thaiNow();

        if (sub === 'set') {
            const minutes = interaction.options.getInteger('minutes') ?? interaction.options.getInteger('duration') ?? 10;
            const clamped = Math.min(Math.max(1, minutes), MAX_MINUTES);
            const until = Date.now() + clamped * 60 * 1000;
            const untilTs = `<t:${Math.floor(until / 1000)}:F> (<t:${Math.floor(until / 1000)}:R>)`;

            try {
                await member.timeout(clamped * 60 * 1000, `[สั่งโดย: ${interaction.user.tag}] ${reason}`);
            } catch (err) {
                return interaction.editReply({ content: `❌ timeout ไม่สำเร็จ: ${err?.message || err}` });
            }

            // แจ้งผู้ถูก timeout ทาง DM (ถ้าปิด DM ไว้ก็ไม่เป็นไร)
            let dmStatus = '✅ ส่งสำเร็จ';
            try {
                await targetUser.send({
                    embeds: [new EmbedBuilder()
                        .setColor(config.colors.warning)
                        .setTitle(`⏳ คุณถูกหมดเวลา (timeout) ในเซิร์ฟเวอร์ ${guild.name}`)
                        .addFields(
                            { name: '⏱️ ระยะเวลา', value: formatMinutes(clamped), inline: true },
                            { name: '🔓 หมดเวลาเมื่อ', value: untilTs, inline: true },
                            { name: '📋 เหตุผล', value: reason, inline: false },
                        )
                        .setFooter({ text: 'ระหว่างนี้จะพิมพ์ข้อความ ตอบกลับ หรือพูดในห้องเสียงไม่ได้' })
                        .setTimestamp()],
                });
            } catch {
                dmStatus = '⚠️ ส่งไม่ได้ (ผู้ใช้ปิด DM)';
            }

            await sendLog(guild, new EmbedBuilder()
                .setColor(config.colors.warning)
                .setTitle('⏳ สมาชิกถูกหมดเวลา (timeout)')
                .setThumbnail(targetUser.displayAvatarURL())
                .addFields(
                    { name: '👤 ผู้ถูก timeout', value: `${targetUser.tag}\n<@${targetUser.id}>`, inline: true },
                    { name: '🛡️ ผู้สั่ง', value: `${interaction.user.tag}\n<@${interaction.user.id}>`, inline: true },
                    { name: '⏱️ ระยะเวลา', value: formatMinutes(clamped), inline: true },
                    { name: '🔓 หมดเวลาเมื่อ', value: untilTs, inline: false },
                    { name: '📋 เหตุผล', value: reason, inline: false },
                    { name: '📨 สถานะ DM', value: dmStatus, inline: true },
                    { name: '📅 วันที่', value: date, inline: true },
                    { name: '🕐 เวลา', value: time, inline: true },
                )
                .setFooter({ text: `User ID: ${targetUser.id}` })
                .setTimestamp());

            try {
                addAdminLog({ action: 'timeout_member', performedBy: interaction.user.id, details: { targetId: targetUser.id, targetTag: targetUser.tag, minutes: clamped, reason, guildId: guild.id } });
            } catch {}

            return interaction.editReply({
                embeds: [new EmbedBuilder()
                    .setColor(config.colors.success)
                    .setTitle('✅ timeout สำเร็จ')
                    .addFields(
                        { name: '👤 สมาชิก', value: targetUser.tag, inline: true },
                        { name: '⏱️ ระยะเวลา', value: formatMinutes(clamped), inline: true },
                        { name: '📨 สถานะ DM', value: dmStatus, inline: true },
                        { name: '🔓 หมดเวลาเมื่อ', value: untilTs, inline: false },
                    )
                    .setTimestamp()],
            });
        }

        // sub === 'remove'
        if (!member.isCommunicationDisabled()) {
            return interaction.editReply({ content: `ℹ️ ${targetUser.tag} ไม่ได้ถูก timeout อยู่` });
        }
        try {
            await member.timeout(null, `[ยกเลิกโดย: ${interaction.user.tag}] ${reason}`);
        } catch (err) {
            return interaction.editReply({ content: `❌ ยกเลิก timeout ไม่สำเร็จ: ${err?.message || err}` });
        }
        await targetUser.send(`✅ คุณได้รับการยกเลิก timeout ในเซิร์ฟเวอร์ **${guild.name}** แล้ว`).catch(() => {});

        await sendLog(guild, new EmbedBuilder()
            .setColor(config.colors.success)
            .setTitle('🔓 ยกเลิก timeout')
            .addFields(
                { name: '👤 สมาชิก', value: `${targetUser.tag}\n<@${targetUser.id}>`, inline: true },
                { name: '🛡️ ผู้ยกเลิก', value: `${interaction.user.tag}\n<@${interaction.user.id}>`, inline: true },
                { name: '📋 เหตุผล', value: reason, inline: false },
                { name: '📅 วันที่', value: `${date} ${time}`, inline: false },
            )
            .setFooter({ text: `User ID: ${targetUser.id}` })
            .setTimestamp());

        try {
            addAdminLog({ action: 'untimeout_member', performedBy: interaction.user.id, details: { targetId: targetUser.id, reason, guildId: guild.id } });
        } catch {}

        return interaction.editReply({ content: `✅ ยกเลิก timeout ให้ ${targetUser.tag} แล้ว` });
    },
};
