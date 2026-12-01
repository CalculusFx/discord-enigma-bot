import { MessageFlags, Events, PermissionFlagsBits } from 'discord.js';
import { pending, removeRequest } from '../services/roleApprovalService.js';
import { report } from '../utils/errorReporter.js';
import { handleRestartDecision } from '../utils/autoRestart.js';

const CEO_ROLES = ['⁺₊✧ CEO ✧⁺₊', 'admin'];
const APPROVER_ROLES = ['⁺₊✧ CEO ✧⁺₊', 'admin ⁺₊✧', '✩‧₊˚ แม่บ้าน ✩‧₊˚'];

// ตอบ interaction แบบปลอดภัย: เลือก reply/followUp ให้ถูก และไม่ throw ถ้า interaction หมดอายุไปแล้ว
async function safeEphemeral(interaction, content) {
    try {
        const payload = { content, flags: MessageFlags.Ephemeral };
        if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
        else await interaction.reply(payload);
    } catch (err) {
        console.warn('[Interaction] Failed to send ephemeral reply:', err?.message || err);
    }
}

// ปิดปุ่มทั้งหมดในข้อความเดิม (ใช้ toJSON เพื่อให้ได้ object ที่ส่งกลับ Discord ได้จริง)
function disabledComponents(message) {
    return (message?.components || []).map(r => {
        const row = typeof r.toJSON === 'function' ? r.toJSON() : r;
        return { ...row, components: (row.components || []).map(c => ({ ...c, disabled: true })) };
    });
}

function baseEmbed(message) {
    const e = message?.embeds?.[0];
    return e ? (typeof e.toJSON === 'function' ? e.toJSON() : { ...e.data }) : {};
}

export default {
    name: Events.InteractionCreate,
    async execute(interaction, client) {
        // handle button interactions for moderation approve/reject
        if (interaction.isButton()) {
            try {
                const idRaw = interaction.customId;

                // ── Role approval buttons ──────────────────────────────────
                if (idRaw.startsWith('role_approve:') || idRaw.startsWith('role_deny:')) {
                    const isVIP = interaction.member?.roles?.cache?.some(r => CEO_ROLES.includes(r.name)) ?? false;
                    if (!isVIP) {
                        return interaction.reply({ content: '❌ เฉพาะ CEO และ admin เท่านั้นที่อนุมัติได้ครับ', flags: MessageFlags.Ephemeral });
                    }

                    const [action, requestId] = idRaw.split(':');
                    const req = pending.get(requestId);

                    if (!req) {
                        return interaction.reply({ content: '⚠️ ไม่พบคำขอนี้ อาจถูกจัดการไปแล้วครับ', flags: MessageFlags.Ephemeral });
                    }
                    // ลบคำขอออกทันที (ก่อน await ใดๆ) กันกรณีกดปุ่มซ้ำ/กดพร้อมกันสองคนแล้วสร้าง role ซ้ำ
                    removeRequest(requestId);

                    const guild = client.guilds.cache.get(req.guildId) || await client.guilds.fetch(req.guildId).catch(() => null);
                    const requester = await client.users.fetch(req.requesterId).catch(() => null);

                    if (action === 'role_approve') {
                        // สร้าง role จริง
                        const newRole = !guild ? null : await guild.roles.create({
                            name: req.roleName,
                            color: req.roleColor || 0,
                            hoist: req.roleHoist,
                            mentionable: req.roleMentionable,
                            permissions: BigInt(req.rolePermissions),
                            reason: `อนุมัติโดย ${interaction.user.tag}`,
                        }).catch(err => { console.error('[RoleApproval] create error:', err); return null; });

                        await interaction.update({
                            embeds: [{ ...baseEmbed(interaction.message), color: 0x57F287, footer: { text: newRole ? `✅ อนุมัติโดย ${interaction.user.tag}` : `⚠️ อนุมัติโดย ${interaction.user.tag} แต่สร้าง role ไม่สำเร็จ` } }],
                            components: disabledComponents(interaction.message),
                        });

                        if (requester) await requester.send(`✅ Role **${req.roleName}** ของคุณได้รับการอนุมัติจาก CEO แล้วครับ${newRole ? ` → ${newRole}` : ''}`).catch(() => null);

                    } else {
                        await interaction.update({
                            embeds: [{ ...baseEmbed(interaction.message), color: 0xED4245, footer: { text: `❌ ปฏิเสธโดย ${interaction.user.tag}` } }],
                            components: disabledComponents(interaction.message),
                        });

                        if (requester) await requester.send(`❌ คำขอสร้าง role **${req.roleName}** ถูกปฏิเสธโดย CEO ครับ`).catch(() => null);
                    }
                    return;
                }

                // ── Role assignment approval buttons ──────────────────────
                if (idRaw.startsWith('assign_approve:') || idRaw.startsWith('assign_deny:')) {
                    const isApprover = interaction.member?.roles?.cache?.some(r => APPROVER_ROLES.includes(r.name)) ?? false;
                    if (!isApprover) {
                        return interaction.reply({ content: '❌ เฉพาะ CEO / admin / แม่บ้าน เท่านั้นที่อนุมัติได้', flags: MessageFlags.Ephemeral });
                    }

                    const [action, requestId] = idRaw.split(':');
                    const req = pending.get(requestId);

                    if (!req) {
                        return interaction.reply({ content: '⚠️ ไม่พบคำขอนี้ อาจถูกจัดการไปแล้ว', flags: MessageFlags.Ephemeral });
                    }
                    // ลบคำขอออกทันที กันกดซ้ำ/กดพร้อมกัน
                    removeRequest(requestId);

                    const guild = client.guilds.cache.get(req.guildId) ?? await client.guilds.fetch(req.guildId).catch(() => null);
                    const requester = await client.users.fetch(req.requesterId).catch(() => null);

                    const disabledRow = disabledComponents(interaction.message);

                    if (action === 'assign_approve') {
                        let assignOk = false;
                        try {
                            if (!guild) throw new Error('guild not found');
                            const guildMember = await guild.members.fetch(req.requesterId);
                            await guildMember.roles.add(req.roleId, `อนุมัติโดย ${interaction.user.tag}`);
                            assignOk = true;
                        } catch (err) {
                            console.error('[RoleAssign] assign error:', err);
                        }

                        await interaction.update({
                            embeds: [{ ...baseEmbed(interaction.message), color: 0x57F287, footer: { text: `✅ อนุมัติโดย ${interaction.user.tag}` } }],
                            components: disabledRow,
                        });

                        if (requester) {
                            await requester.send(
                                assignOk
                                    ? `✅ คำขอยศ **${req.roleName}** ของคุณได้รับการอนุมัติแล้ว`
                                    : `⚠️ คำขอยศ **${req.roleName}** ได้รับการอนุมัติ แต่ไม่สามารถมอบยศให้ได้ กรุณาแจ้ง admin`
                            ).catch(() => null);
                        }

                    } else {
                        await interaction.update({
                            embeds: [{ ...baseEmbed(interaction.message), color: 0xED4245, footer: { text: `❌ ปฏิเสธโดย ${interaction.user.tag}` } }],
                            components: disabledRow,
                        });

                        if (requester) {
                            await requester.send(`❌ คำขอยศ **${req.roleName}** ถูกปฏิเสธโดย admin`).catch(() => null);
                        }
                    }
                    return;
                }

                // ── Restart approval buttons (โหมดเฝ้ายาม) ─────────────────
                if (idRaw.startsWith('restart_approve:') || idRaw.startsWith('restart_reject:')) {
                    await handleRestartDecision(interaction);
                    return;
                }

                // ── Moderation pattern buttons ─────────────────────────────
                if (idRaw.startsWith('mod_approve:') || idRaw.startsWith('mod_reject:')) {
                    // เดิมไม่มีการเช็คสิทธิ์ — ใครก็ได้ที่เห็นข้อความสามารถกดอนุมัติ/ลบ pattern ได้
                    const canModerate = (interaction.member?.roles?.cache?.some(r => CEO_ROLES.includes(r.name)) ?? false)
                        || (interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) ?? false);
                    if (!canModerate) {
                        return interaction.reply({ content: '❌ เฉพาะ CEO / admin หรือผู้มีสิทธิ์ Manage Messages เท่านั้น', flags: MessageFlags.Ephemeral });
                    }
                    const [action, encoded] = idRaw.split(':');
                    const patternId = decodeURIComponent(encoded || '');
                    // if patternId looks numeric, pass as number
                    const pid = (/^\d+$/.test(patternId) ? Number(patternId) : patternId);
                    if (action === 'mod_approve') {
                            const updated = await client.moderationService.approveLearnedPattern(pid, interaction.user.id);
                            // update original message embed: disable buttons and add approval note
                            try {
                                const orig = interaction.message;
                                const embed = orig.embeds?.[0];
                                const updatedEmbed = embed ? baseEmbed(orig) : { title: 'Pattern approved' };
                                const actor = `${interaction.user.tag}`;
                                const now = new Date().toISOString();
                                updatedEmbed.footer = { text: `Approved by ${actor} • ${now}` };
                                await interaction.update({ embeds: [updatedEmbed], components: disabledComponents(orig) });
                            } catch (err) {
                                // fallback to ephemeral reply
                                await safeEphemeral(interaction, updated ? '✅ Pattern approved' : '⚠️ ไม่สามารถยืนยัน pattern ได้');
                            }
                        } else if (action === 'mod_reject') {
                            const result = await client.moderationService.rejectLearnedPattern(pid, interaction.user.id);
                            try {
                                const orig = interaction.message;
                                const embed = orig.embeds?.[0];
                                const updatedEmbed = embed ? baseEmbed(orig) : { title: 'Pattern rejected' };
                                const actor = `${interaction.user.tag}`;
                                const now = new Date().toISOString();
                                updatedEmbed.footer = { text: `Rejected by ${actor} • ${now}` };
                                await interaction.update({ embeds: [updatedEmbed], components: disabledComponents(orig) });
                            } catch (err) {
                                await safeEphemeral(interaction, result ? '🗑️ Pattern rejected and removed' : '⚠️ ไม่สามารถลบ pattern ได้');
                            }
                        }
                    return;
                }
            } catch (err) {
                console.error('Button interaction error:', err);
                report('error', 'ButtonInteraction', err);
                await safeEphemeral(interaction, '❌ เกิดข้อผิดพลาดในการดำเนินการ');
            }
            return;
        }

        if (!interaction.isChatInputCommand()) return;

        // ทุกคำสั่งใช้ interaction.guild — ถ้าเรียกใน DM จะ crash จึงตัดทิ้งตั้งแต่ต้น
        if (!interaction.inGuild()) {
            return safeEphemeral(interaction, '❌ คำสั่งนี้ใช้ได้เฉพาะในเซิร์ฟเวอร์เท่านั้น');
        }

        const command = client.commands.get(interaction.commandName);

        if (!command) {
            console.error(`Command ${interaction.commandName} not found`);
            return;
        }

        // Cooldown handling
        const { cooldowns } = client;

        if (!cooldowns.has(command.data.name)) {
            cooldowns.set(command.data.name, new Map());
        }

        const now = Date.now();
        const timestamps = cooldowns.get(command.data.name);
        const cooldownAmount = (command.cooldown ?? 3) * 1000;

        if (timestamps.has(interaction.user.id)) {
            const expirationTime = timestamps.get(interaction.user.id) + cooldownAmount;

            if (now < expirationTime) {
                // Ensure non-negative timeLeft (avoid tiny negative values due to timing)
                const timeLeft = Math.max(0, (expirationTime - now) / 1000);
                return interaction.reply({
                    content: `⏳ กรุณารอ ${timeLeft.toFixed(1)} วินาที ก่อนใช้คำสั่ง \`${command.data.name}\` อีกครั้ง`,
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        timestamps.set(interaction.user.id, now);
        // Clamp timeout to at least 1ms to avoid negative-duration warnings
        const timeoutDelay = Math.max(1, cooldownAmount);
        setTimeout(() => timestamps.delete(interaction.user.id), timeoutDelay);

        try {
            await command.execute(interaction, client);
        } catch (error) {
            console.error(`Error executing ${interaction.commandName}:`, error);
            report('error', `Command:${interaction.commandName}`, error, {
                'ผู้ใช้': interaction.user?.tag ?? '-',
                'Guild': interaction.guild?.name ?? '-',
            });

            await safeEphemeral(interaction, '❌ เกิดข้อผิดพลาดในการทำงานคำสั่งนี้');
        }
    },
};
