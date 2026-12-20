'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const tempRoles = require('../services/tempRoles');
const embeds = require('../utils/embeds');
const { assertCanManageRole, denyMessage } = require('../utils/permissions');
const { formatDuration } = require('../utils/duration');

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });
const stamp = ms => `<t:${Math.floor(ms / 1000)}:R> (<t:${Math.floor(ms / 1000)}:f>)`;
const quiet = { parse: [] };

module.exports = {
    data: new SlashCommandBuilder()
        .setName('temprole')
        .setDescription('Give a role for a set time. Oscar removes it when the time is up.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand(s => s
            .setName('give')
            .setDescription('Give a member a role for a set time.')
            .addUserOption(o => o.setName('member').setDescription('Who gets the role').setRequired(true))
            .addRoleOption(o => o.setName('role').setDescription('The role to give').setRequired(true))
            .addStringOption(o => o.setName('duration').setDescription('How long: 30m, 12h, 7d, 2w or a mix like 1d12h').setRequired(true).setMaxLength(20))
            .addStringOption(o => o.setName('reason').setDescription('Why (shown in the audit log)').setMaxLength(tempRoles.MAX_REASON)))
        .addSubcommand(s => s
            .setName('extend')
            .setDescription('Add time to a temporary role that is still running.')
            .addUserOption(o => o.setName('member').setDescription('Who has the role').setRequired(true))
            .addRoleOption(o => o.setName('role').setDescription('The role').setRequired(true))
            .addStringOption(o => o.setName('duration').setDescription('How much time to add, for example 3d').setRequired(true).setMaxLength(20)))
        .addSubcommand(s => s
            .setName('remove')
            .setDescription('End a temporary role now.')
            .addUserOption(o => o.setName('member').setDescription('Who has the role').setRequired(true))
            .addRoleOption(o => o.setName('role').setDescription('The role').setRequired(true)))
        .addSubcommand(s => s
            .setName('list')
            .setDescription('Show temporary roles that are running.')
            .addUserOption(o => o.setName('member').setDescription('Only this member'))),

    async execute(interaction) {
        if (!interaction.inGuild()) return interaction.reply(ephemeral('This only works in a server.'));

        const sub = interaction.options.getSubcommand();
        const guild = interaction.guild;

        if (sub === 'list') {
            const user = interaction.options.getUser('member');
            const rows = tempRoles.list(guild.id, { userId: user?.id ?? null, limit: 25 });

            if (!rows.length) return interaction.reply(ephemeral(user ? 'That member has no temporary roles.' : 'No temporary roles are running.'));

            const total = tempRoles.count(guild.id);
            const lines = rows.map(r => `<@${r.user_id}> has <@&${r.role_id}>, ends ${stamp(r.expires_at)}`);
            const more = !user && total > rows.length ? `\n\nShowing ${rows.length} of ${total}, the ones that end first.` : '';

            return interaction.reply({
                embeds: [embeds.card({ title: 'Temporary roles', description: lines.join('\n') + more })],
                allowedMentions: quiet,
                flags: MessageFlags.Ephemeral
            });
        }

        const member = interaction.options.getMember('member');
        const role = interaction.options.getRole('role');
        if (!member || !role) return interaction.reply(ephemeral('I could not find that member or role.'));

        const check = await assertCanManageRole(interaction.member, member, role);
        if (!check.ok) return interaction.reply(ephemeral(denyMessage(check)));

        if (sub === 'remove') {
            const row = tempRoles.get(guild.id, member.id, role.id);
            if (!row) return interaction.reply(ephemeral(`${member} does not have ${role} as a temporary role.`));

            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            await tempRoles.end(guild, row, `Ended by ${interaction.user.tag}`);

            return interaction.editReply({
                content: row.had_before
                    ? `Ended the temporary grant. ${member} had ${role} before it started, so they keep it.`
                    : `Took ${role} off ${member}.`,
                allowedMentions: quiet
            });
        }

        const length = tempRoles.parseLength(interaction.options.getString('duration'));
        if (!length) return interaction.reply(ephemeral('I could not read that duration. Use something like 30m, 12h, 7d or 2w. The longest is 365 days.'));

        if (sub === 'extend') {
            const endsAt = tempRoles.extend(guild.id, member.id, role.id, length);
            if (!endsAt) return interaction.reply(ephemeral(`${member} does not have ${role} as a temporary role. Use /temprole give first.`));

            if (endsAt - Date.now() > tempRoles.MAX_DURATION_MS) {
                tempRoles.extend(guild.id, member.id, role.id, -length);
                return interaction.reply(ephemeral('That would run longer than 365 days.'));
            }

            return interaction.reply({ content: `${member} keeps ${role} until ${stamp(endsAt)}.`, allowedMentions: quiet, flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        let result;
        try {
            result = await tempRoles.grant(member, role, {
                durationMs: length,
                grantedBy: interaction.user.id,
                reason: interaction.options.getString('reason')
            });
        } catch (error) {
            return interaction.editReply('I could not give that role. Check that I have Manage Roles and that my role is above it.');
        }

        const notes = [];
        if (result.hadBefore) notes.push('They already had this role, so Oscar will leave it on when the time ends.');
        if (result.changed) notes.push('This replaced the earlier end time.');

        return interaction.editReply({
            content: `${member} has ${role} for ${formatDuration(length)}. It ends ${stamp(result.expiresAt)}.${notes.length ? `\n${notes.join(' ')}` : ''}`,
            allowedMentions: quiet
        });
    }
};
