import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } from 'discord.js';
import config from '../../config.js';
import { checkAdminPassword } from '../../utils/adminAuth.js';
import { manualRestart, isRestartInProgress } from '../../utils/autoRestart.js';
import { addAdminLog, IS_PERSISTENT_DATA_DIR } from '../../services/database.js';

export default {
    cooldown: 30,
    data: new SlashCommandBuilder()
        .setName('restart')
        .setDescription('รีสตาร์ทบอทและเริ่มการทำงานใหม่ทั้งหมด (เฉพาะผู้ดูแล ต้องใส่รหัส)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addStringOption(opt => opt.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('เหตุผล (บันทึกลง log)').setRequired(false)),

    async execute(interaction) {
        if (!checkAdminPassword(interaction.options.getString('password'))) {
            return interaction.reply({ content: '❌ รหัสผ่านไม่ถูกต้อง', flags: MessageFlags.Ephemeral });
        }
        if (isRestartInProgress()) {
            return interaction.reply({ content: '⏳ กำลังรีสตาร์ทอยู่แล้ว', flags: MessageFlags.Ephemeral });
        }

        const reason = interaction.options.getString('reason') || '';
        try {
            addAdminLog({ action: 'manual_restart', performedBy: interaction.user.id, details: { reason, guildId: interaction.guild.id } });
        } catch {}

        const embed = new EmbedBuilder()
            .setColor(config.colors.warning)
            .setTitle('🔄 กำลังรีสตาร์ทบอท')
            .setDescription(
                'บอทจะประกาศในห้องเสียงที่อยู่ ตัดการเชื่อมต่อ แล้วเริ่มใหม่ภายในไม่กี่วินาที\n' +
                'ใช้ `/selfcheck` หลังบอทกลับมาออนไลน์เพื่อตรวจว่าทุกอย่างปกติ' +
                (IS_PERSISTENT_DATA_DIR ? '' : '\n\n⚠️ ยังไม่ได้ตั้ง `DATA_DIR` (Railway Volume) — ข้อมูลที่บันทึกระหว่างรันอาจหายหลังรีสตาร์ท')
            )
            .addFields({ name: 'สั่งโดย', value: interaction.user.tag, inline: true })
            .setTimestamp();
        if (reason) embed.addFields({ name: 'เหตุผล', value: reason.slice(0, 1000), inline: true });

        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });

        // ไม่ await: ให้ reply ออกไปก่อน แล้วค่อยรีสตาร์ท (process จะ exit ในฟังก์ชันนี้)
        setTimeout(() => {
            manualRestart(interaction.user.tag, reason).catch(err => {
                console.error('[Restart] manual restart failed:', err);
                process.exit(1);
            });
        }, 500);
    },
};
