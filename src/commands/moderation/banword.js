import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } from 'discord.js';
import config from '../../config.js';
import { checkAdminPassword } from '../../utils/adminAuth.js';
import { addCustomBannedWord, removeCustomBannedWord, getCustomBannedWords, addAdminLog } from '../../services/database.js';
import { checkBannedWords } from '../../services/moderation/wordFilter.js';

const TYPE_LABEL = { profanity: 'คำหยาบ', hate: 'เหยียดเพศ/สีผิว/เชื้อชาติ', ageism: 'เหยียดอายุ', gambling: 'การพนัน', scam: 'หลอกลวง', illegal: 'ผิดกฎหมาย' };

export default {
    data: new SlashCommandBuilder()
        .setName('banword')
        .setDescription('จัดการคำต้องห้ามที่ผู้ดูแลเพิ่มเอง (ต้องใส่รหัส)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand(sc => sc
            .setName('add')
            .setDescription('เพิ่มคำต้องห้าม (จับคำพิมพ์เลี่ยงให้อัตโนมัติ เช่น เว้นวรรค/ตัวอักษรคล้าย)')
            .addStringOption(o => o.setName('word').setDescription('คำที่ต้องการแบน').setRequired(true).setMaxLength(60))
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true))
            .addStringOption(o => o.setName('type').setDescription('ประเภท (ค่าเริ่มต้น: คำหยาบ)').setRequired(false)
                .addChoices(...Object.entries(TYPE_LABEL).map(([value, name]) => ({ name, value })))))
        .addSubcommand(sc => sc
            .setName('remove')
            .setDescription('ลบคำต้องห้าม (ระบุคำหรือ id)')
            .addStringOption(o => o.setName('word').setDescription('คำหรือ id ที่ต้องการลบ').setRequired(true))
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true)))
        .addSubcommand(sc => sc
            .setName('list')
            .setDescription('ดูรายการคำต้องห้ามที่เพิ่มเอง')
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true)))
        .addSubcommand(sc => sc
            .setName('test')
            .setDescription('ทดสอบว่าข้อความนี้จะโดนกรองหรือไม่ (ไม่ลงโทษ)')
            .addStringOption(o => o.setName('text').setDescription('ข้อความที่ต้องการทดสอบ').setRequired(true))
            .addStringOption(o => o.setName('password').setDescription('รหัสผ่าน Admin').setRequired(true))),

    async execute(interaction, client) {
        if (!checkAdminPassword(interaction.options.getString('password'))) {
            return interaction.reply({ content: '❌ รหัสผ่านไม่ถูกต้อง', flags: MessageFlags.Ephemeral });
        }
        const sub = interaction.options.getSubcommand();

        if (sub === 'add') {
            const word = interaction.options.getString('word').trim();
            const type = interaction.options.getString('type') || 'profanity';
            if (Array.from(word).length < 2) {
                return interaction.reply({ content: '❌ คำต้องยาวอย่างน้อย 2 ตัวอักษร (คำสั้นเกินไปจะไปจับคำปกติ)', flags: MessageFlags.Ephemeral });
            }
            const { entry, created } = addCustomBannedWord(word, type, interaction.user.id);
            if (!created) {
                return interaction.reply({ content: `ℹ️ มีคำนี้อยู่แล้ว (id=${entry.id}, ${TYPE_LABEL[entry.type] || entry.type})`, flags: MessageFlags.Ephemeral });
            }
            try { addAdminLog({ action: 'banword_add', performedBy: interaction.user.id, details: { id: entry.id, word: entry.word, type } }); } catch {}
            return interaction.reply({
                content: `✅ เพิ่มคำต้องห้าม **${entry.word}** (id=${entry.id}, ${TYPE_LABEL[type] || type}) แล้ว — มีผลทันที`,
                flags: MessageFlags.Ephemeral,
            });
        }

        if (sub === 'remove') {
            const key = interaction.options.getString('word');
            const removed = removeCustomBannedWord(key);
            if (!removed) return interaction.reply({ content: `❌ ไม่พบคำ/id "${key}" ในรายการที่เพิ่มเอง`, flags: MessageFlags.Ephemeral });
            try { addAdminLog({ action: 'banword_remove', performedBy: interaction.user.id, details: { id: removed.id, word: removed.word } }); } catch {}
            return interaction.reply({ content: `🗑️ ลบคำต้องห้าม **${removed.word}** (id=${removed.id}) แล้ว`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'list') {
            const words = getCustomBannedWords();
            if (words.length === 0) {
                return interaction.reply({ content: 'ยังไม่มีคำต้องห้ามที่เพิ่มเอง (คำในตัวของระบบยังทำงานอยู่ตามปกติ)', flags: MessageFlags.Ephemeral });
            }
            const lines = words.map(w => `**#${w.id}** \`${w.word}\` — ${TYPE_LABEL[w.type] || w.type}${w.addedBy ? ` (โดย <@${w.addedBy}>)` : ''}`);
            const embed = new EmbedBuilder()
                .setColor(config.colors.primary)
                .setTitle(`🚫 คำต้องห้ามที่เพิ่มเอง (${words.length})`)
                .setDescription(lines.join('\n').slice(0, 4000));
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        if (sub === 'test') {
            const text = interaction.options.getString('text');
            const direct = checkBannedWords(text);
            const full = await client.moderationService.checkMessage(text, interaction.guild.id);
            const r = direct || (full?.isViolation ? full : null);
            return interaction.reply({
                content: r
                    ? `🚫 จะโดนกรอง — ประเภท: **${r.type}**, ตรงกับ: \`${r.pattern ?? '-'}\`, เหตุผล: ${r.reason}`
                    : '✅ ข้อความนี้ผ่าน ไม่โดนกรอง',
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
