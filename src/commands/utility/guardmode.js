import { SlashCommandBuilder, ChannelType, MessageFlags } from 'discord.js';
import config from '../../config.js';
import { getGuardMode, setGuardMode, addAdminLog } from '../../services/database.js';
import { report } from '../../utils/errorReporter.js';

const ENABLE_TEXT = 'เปิดใช้งานโหมดเฝ้ายามแล้ว บอทจะประจำอยู่ที่ห้องนี้จนกว่าจะถูกปิดโดยผู้ดูแล';
const DISABLE_TEXT = 'ปิดใช้งานโหมดเฝ้ายามแล้ว';

export default {
    data: new SlashCommandBuilder()
        .setName('guardmode')
        .setDescription('เปิด/ปิดโหมดเฝ้ายาม (บอทประจำอยู่ห้องเสียงเดียวตลอด ไม่ย้ายไปไหน)')
        .addStringOption(opt =>
            opt.setName('action')
                .setDescription('เปิดหรือปิดโหมดเฝ้ายาม')
                .setRequired(true)
                .addChoices(
                    { name: 'เปิด', value: 'on' },
                    { name: 'ปิด', value: 'off' },
                )
        )
        .addStringOption(opt =>
            opt.setName('password')
                .setDescription('รหัสผ่านผู้ดูแล')
                .setRequired(true)
        )
        .addChannelOption(opt =>
            opt.setName('channel')
                .setDescription('ห้องเสียงที่จะให้บอทเฝ้า (จำเป็นตอนเปิด)')
                .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        ),

    async execute(interaction, client) {
        const password = interaction.options.getString('password');
        if (password !== config.admin.password) {
            return interaction.reply({ content: '❌ รหัสผ่านไม่ถูกต้อง', flags: MessageFlags.Ephemeral });
        }

        const action = interaction.options.getString('action');
        const guildId = interaction.guild.id;
        const current = getGuardMode(guildId);

        if (action === 'on') {
            const channel = interaction.options.getChannel('channel');
            if (!channel) {
                return interaction.reply({ content: '❌ กรุณาระบุห้องเสียงที่จะให้บอทเฝ้า', flags: MessageFlags.Ephemeral });
            }

            const permissions = channel.permissionsFor(interaction.guild.members.me);
            if (!permissions?.has('Connect') || !permissions?.has('Speak')) {
                return interaction.reply({ content: '❌ บอทไม่มีสิทธิ์เข้าหรือพูดในห้องนี้', flags: MessageFlags.Ephemeral });
            }

            setGuardMode(guildId, {
                enabled: true,
                channelId: channel.id,
                enabledBy: interaction.user.id,
                enabledAt: new Date().toISOString(),
            });

            try { addAdminLog({ action: 'guardmode_on', performedBy: interaction.user.id, details: { guildId, channelId: channel.id } }); } catch {}

            await interaction.reply({ content: `🛡️ เปิดโหมดเฝ้ายามแล้ว ที่ห้อง ${channel}` });

            client.ttsService?._playTTSOnce(channel, ENABLE_TEXT).catch(err => {
                console.error('[GuardMode] TTS announce failed:', err?.message || err);
            });
            report('info', 'GuardMode', `เปิดโหมดเฝ้ายามที่ห้อง "${channel.name}" (${interaction.guild.name}) โดย ${interaction.user.tag}`);
        } else {
            setGuardMode(guildId, {
                enabled: false,
                channelId: null,
                enabledBy: interaction.user.id,
                enabledAt: new Date().toISOString(),
            });

            try { addAdminLog({ action: 'guardmode_off', performedBy: interaction.user.id, details: { guildId } }); } catch {}

            await interaction.reply({ content: '🛡️ ปิดโหมดเฝ้ายามแล้ว' });

            if (current?.channelId) {
                const prevChannel = interaction.guild.channels.cache.get(current.channelId);
                if (prevChannel) {
                    client.ttsService?._playTTSOnce(prevChannel, DISABLE_TEXT).catch(err => {
                        console.error('[GuardMode] TTS announce failed:', err?.message || err);
                    });
                }
            }
            report('info', 'GuardMode', `ปิดโหมดเฝ้ายาม (${interaction.guild.name}) โดย ${interaction.user.tag}`);
        }
    },
};
