const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const invites = require('../services/invites');
const embeds = require('../utils/embeds');
const { canManage, canManageRole, canBotManageRole, denyMessage } = require('../utils/permissions');

const quiet = { parse: [] };
const ts = ms => `<t:${Math.floor(ms / 1000)}:R>`;

function statLines(s) {
    return [
        `Joined: ${s.joins}`,
        `Still in the server: ${s.active}`,
        `Left: ${s.left}`,
        `Rejoined: ${s.rejoins}`
    ].join('\n');
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('invites')
        .setDescription('Invite statistics for this server.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('view').setDescription('Invite statistics for a member.')
                .addUserOption(o => o.setName('user').setDescription('Member (default: you).')))
        .addSubcommand(sub => sub.setName('leaderboard').setDescription('Members with the most invites.'))
        .addSubcommand(sub =>
            sub.setName('history').setDescription('The latest people a member invited.')
                .addUserOption(o => o.setName('user').setDescription('Member (default: you).')))
        .addSubcommand(sub =>
            sub.setName('who').setDescription('Who invited a member.')
                .addUserOption(o => o.setName('user').setDescription('Member.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('code').setDescription('Statistics for one invite code.')
                .addStringOption(o => o.setName('code').setDescription('The invite code or link.').setRequired(true).setMaxLength(100)))
        .addSubcommand(sub =>
            sub.setName('reward-add').setDescription('Staff: give a role at a number of invites.')
                .addIntegerOption(o => o.setName('invites').setDescription('Members needed.').setRequired(true).setMinValue(1).setMaxValue(10000))
                .addRoleOption(o => o.setName('role').setDescription('Role to give.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('reward-remove').setDescription('Staff: remove an invite reward.')
                .addIntegerOption(o => o.setName('invites').setDescription('The invite count of the reward.').setRequired(true).setMinValue(1)))
        .addSubcommand(sub => sub.setName('rewards').setDescription('Show the invite rewards.')),

    meta: {
        category: 'Community',
        usage: '/invites view [user]',
        examples: ['/invites view', '/invites leaderboard', '/invites reward-add invites:10 role:@Recruiter'],
        relatedCommands: ['lb', 'welcome']
    },

    async execute(interaction) {
        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();
        const reply = (content, extra = {}) =>
            interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet, ...extra });

        if (sub === 'view') {
            const user = interaction.options.getUser('user') ?? interaction.user;
            return interaction.reply({
                embeds: [embeds.card({ title: user.username, description: statLines(invites.stats(guildId, user.id)), thumbnail: user.displayAvatarURL() })],
                allowedMentions: quiet
            });
        }

        if (sub === 'leaderboard') {
            const rows = invites.leaderboard(guildId, 10);
            if (!rows.length) return reply('No invites have been tracked yet.');

            const lines = rows.map((r, i) => `${i + 1}. <@${r.user_id}> - ${r.active} (${r.joins} joined, ${r.left} left)`);
            return interaction.reply({ embeds: [embeds.card({ title: 'Invite leaderboard', description: lines.join('\n') })], allowedMentions: quiet });
        }

        if (sub === 'history') {
            const user = interaction.options.getUser('user') ?? interaction.user;
            const rows = invites.history(guildId, user.id, 10);
            if (!rows.length) return reply(`${user.username} has not invited anyone that Oscar tracked.`);

            const lines = rows.map(r => `<@${r.user_id}> ${ts(r.joined_at)}${r.left_at ? ' (left)' : ''}${r.code ? ` via ${r.code}` : ''}`);
            return interaction.reply({ embeds: [embeds.card({ title: `Invited by ${user.username}`, description: lines.join('\n') })], allowedMentions: quiet });
        }

        if (sub === 'who') {
            const user = interaction.options.getUser('user');
            const row = invites.inviterOf(guildId, user.id);
            if (!row) return reply(`Oscar has no record of how ${user.username} joined.`);

            return reply(`${user.username} was invited by <@${row.inviter_id}> ${ts(row.joined_at)}${row.code ? ` (code ${row.code})` : ''}.`);
        }

        if (sub === 'code') {
            const raw = interaction.options.getString('code').trim();
            const code = raw.split('/').pop();
            const info = invites.codeStats(guildId, code);
            if (!info) return reply('No tracked joins used that code.');

            return reply(`Code ${code}, created by <@${info.inviter_id}>: ${info.joins} joined, ${info.left} left.`);
        }

        if (sub === 'rewards') {
            const rewards = invites.listRewards(guildId);
            if (!rewards.length) return reply('No invite rewards are set.');
            return reply(rewards.map(r => `${r.invites} invites: <@&${r.role_id}>`).join('\n'));
        }

        // Reward management is staff only.
        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return reply('You need the Manage Server permission to manage invite rewards.');
        }

        if (sub === 'reward-remove') {
            const count = interaction.options.getInteger('invites');
            return reply(invites.removeReward(guildId, count) ? `Removed the reward at ${count} invites.` : `There is no reward at ${count} invites.`);
        }

        const count = interaction.options.getInteger('invites');
        const role = interaction.options.getRole('role');

        const actorCheck = canManageRole(interaction.member, role);
        if (!actorCheck.ok) return reply(denyMessage(actorCheck));

        const botCheck = await canBotManageRole(interaction.guild, role);
        if (!botCheck.ok) return reply(denyMessage(botCheck));

        if (invites.addReward(guildId, count, role.id) === 'full') {
            return reply(`You can have up to ${invites.MAX_REWARDS} invite rewards. Remove one first.`);
        }

        return reply(`Members who reach ${count} invites will receive ${role}.`);
    }
};
