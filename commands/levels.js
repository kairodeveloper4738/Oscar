const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const database = require('../services/database');
const leveling = require('../services/leveling');
const embeds = require('../utils/embeds');
const { canManage, canManageRole, canBotManageRole } = require('../utils/permissions');

const quiet = { parse: [] };

module.exports = {
    data: new SlashCommandBuilder()
        .setName('levels')
        .setDescription('Set up levels, rewards and the leaderboard.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('settings').setDescription('Change how levels work, or show the current settings.')
                .addStringOption(o =>
                    o.setName('announce').setDescription('Where level-ups are announced.')
                        .addChoices(
                            { name: 'Same channel', value: 'same' },
                            { name: 'A set channel', value: 'channel' },
                            { name: 'Off', value: 'off' }))
                .addChannelOption(o =>
                    o.setName('channel').setDescription('Channel for level-up messages.')
                        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
                .addStringOption(o =>
                    o.setName('message').setMaxLength(200)
                        .setDescription('Use {user}, {username} and {level}. Type "default" to reset.'))
                .addIntegerOption(o => o.setName('min_xp').setDescription('Least XP per message.').setMinValue(1).setMaxValue(100))
                .addIntegerOption(o => o.setName('max_xp').setDescription('Most XP per message.').setMinValue(1).setMaxValue(100))
                .addIntegerOption(o => o.setName('cooldown').setDescription('Seconds between XP gains.').setMinValue(0).setMaxValue(3600))
                .addBooleanOption(o => o.setName('keep_roles').setDescription('Keep earlier reward roles (off = only the newest).'))
                .addBooleanOption(o => o.setName('voice_xp').setDescription('Give XP for time spent in voice channels.'))
                .addIntegerOption(o => o.setName('voice_rate').setDescription('XP per minute in voice.').setMinValue(1).setMaxValue(100)))
        .addSubcommand(sub =>
            sub.setName('reward-add').setDescription('Give a role at a level.')
                .addIntegerOption(o => o.setName('level').setDescription('Level.').setRequired(true).setMinValue(1).setMaxValue(500))
                .addRoleOption(o => o.setName('role').setDescription('Role to give.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('reward-remove').setDescription('Remove a level reward.')
                .addIntegerOption(o => o.setName('level').setDescription('Level.').setRequired(true).setMinValue(1).setMaxValue(500)))
        .addSubcommand(sub => sub.setName('rewards').setDescription('List level rewards.'))
        .addSubcommand(sub =>
            sub.setName('ignore').setDescription('Stop (or resume) XP in a channel.')
                .addChannelOption(o =>
                    o.setName('channel').setDescription('Channel.').setRequired(true)
                        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice)))
        .addSubcommand(sub =>
            sub.setName('ignore-role').setDescription('Stop (or resume) XP for a role.')
                .addRoleOption(o => o.setName('role').setDescription('Role.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('multiplier-set').setDescription('Boost XP for the server, a role or a channel.')
                .addStringOption(o => o.setName('kind').setDescription('What it applies to.').setRequired(true)
                    .addChoices({ name: 'Whole server', value: 'global' }, { name: 'Role', value: 'role' }, { name: 'Channel', value: 'channel' }))
                .addNumberOption(o => o.setName('value').setDescription('For example 2 for double XP. 0.1 to 10.').setRequired(true).setMinValue(0.1).setMaxValue(10))
                .addRoleOption(o => o.setName('role').setDescription('Needed for the role kind.'))
                .addChannelOption(o => o.setName('channel').setDescription('Needed for the channel kind.')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice)))
        .addSubcommand(sub =>
            sub.setName('multiplier-remove').setDescription('Remove an XP multiplier.')
                .addStringOption(o => o.setName('kind').setDescription('What it applied to.').setRequired(true)
                    .addChoices({ name: 'Whole server', value: 'global' }, { name: 'Role', value: 'role' }, { name: 'Channel', value: 'channel' }))
                .addRoleOption(o => o.setName('role').setDescription('For the role kind.'))
                .addChannelOption(o => o.setName('channel').setDescription('For the channel kind.')))
        .addSubcommand(sub => sub.setName('multipliers').setDescription('Show XP multipliers and ignored roles.'))
        .addSubcommand(sub =>
            sub.setName('reset').setDescription('Reset one member\'s XP.')
                .addUserOption(o => o.setName('user').setDescription('Member.').setRequired(true)))
        .addSubcommand(sub => sub.setName('leaderboard').setDescription('Top members by level.')),

    meta: {
        category: 'Server Management',
        usage: '/levels settings',
        examples: ['/levels settings announce:channel channel:#levels', '/levels reward-add level:10 role:@Regular'],
        relatedCommands: ['rank']
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;

        // everyone can open the leaderboard, even though the command is staff-only by default
        if (sub !== 'leaderboard' && !canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({
                content: 'You need the Manage Server permission to use this.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'leaderboard') {
            const rows = database.topXP(guildId, 10);
            if (!rows.length) {
                return interaction.reply({ content: 'Nobody has earned XP yet.', flags: MessageFlags.Ephemeral });
            }
            const lines = rows.map((row, i) => `**${i + 1}.** <@${row.user_id}> - level ${row.level} (${row.xp} XP)`);
            return interaction.reply({
                embeds: [embeds.card({ title: 'Levels', description: lines.join('\n') })],
                allowedMentions: quiet
            });
        }

        if (sub === 'settings') {
            const patch = {};
            const o = interaction.options;
            const announce = o.getString('announce');
            const channel = o.getChannel('channel');
            const message = o.getString('message');

            if (announce) patch.announce = announce;
            if (channel) {
                patch.channel_id = channel.id;
                if (!announce) patch.announce = 'channel';
            }
            if (message !== null) patch.message = message.toLowerCase() === 'default' ? null : message;
            for (const key of ['min_xp', 'max_xp']) {
                if (o.getInteger(key) !== null) patch[key === 'min_xp' ? 'xp_min' : 'xp_max'] = o.getInteger(key);
            }
            if (o.getInteger('cooldown') !== null) patch.cooldown = o.getInteger('cooldown');
            if (o.getBoolean('keep_roles') !== null) patch.keep_roles = o.getBoolean('keep_roles') ? 1 : 0;
            if (o.getBoolean('voice_xp') !== null) patch.voice_xp = o.getBoolean('voice_xp') ? 1 : 0;
            if (o.getInteger('voice_rate') !== null) patch.voice_xp_rate = o.getInteger('voice_rate');

            const current = leveling.getConfig(guildId);
            const min = patch.xp_min ?? current.xp_min;
            const max = patch.xp_max ?? current.xp_max;
            if (min > max) {
                return interaction.reply({ content: 'Minimum XP cannot be higher than maximum XP.', flags: MessageFlags.Ephemeral });
            }
            if ((patch.announce ?? current.announce) === 'channel' && !(patch.channel_id ?? current.channel_id)) {
                return interaction.reply({ content: 'Pick a channel for level-up messages.', flags: MessageFlags.Ephemeral });
            }

            const cfg = Object.keys(patch).length ? leveling.setConfig(guildId, patch) : current;
            const where = cfg.announce === 'channel' ? `<#${cfg.channel_id}>` : cfg.announce === 'same' ? 'same channel' : 'off';
            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Level settings',
                    fields: [
                        { name: 'Announcements', value: where, inline: true },
                        { name: 'XP per message', value: `${cfg.xp_min} to ${cfg.xp_max}`, inline: true },
                        { name: 'Cooldown', value: `${cfg.cooldown}s`, inline: true },
                        { name: 'Old reward roles', value: cfg.keep_roles ? 'Kept' : 'Replaced', inline: true },
                        { name: 'Voice XP', value: cfg.voice_xp ? `${cfg.voice_xp_rate} per minute` : 'Off', inline: true },
                        { name: 'Message', value: cfg.message || leveling.DEFAULT_MESSAGE }
                    ]
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'reward-add') {
            const level = interaction.options.getInteger('level');
            const role = interaction.options.getRole('role');
            const actor = canManageRole(interaction.member, role);
            const bot = await canBotManageRole(interaction.guild, role);
            if (!actor.ok || !bot.ok) {
                return interaction.reply({
                    content: !actor.ok
                        ? 'You cannot manage that role.'
                        : 'I cannot assign that role. Move my role above it first.',
                    flags: MessageFlags.Ephemeral
                });
            }
            leveling.addReward(guildId, level, role.id);
            return interaction.reply({
                content: `${role} will be given at level ${level}.`,
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'reward-remove') {
            const level = interaction.options.getInteger('level');
            return interaction.reply({
                content: leveling.removeReward(guildId, level) ? `Removed the level ${level} reward.` : `No reward is set for level ${level}.`,
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'rewards') {
            const list = leveling.rewards(guildId);
            return interaction.reply({
                content: list.length ? list.map(r => `Level ${r.level}: <@&${r.role_id}>`).join('\n') : 'No level rewards yet.',
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'ignore') {
            const channel = interaction.options.getChannel('channel');
            const ignored = leveling.toggleIgnored(guildId, channel.id);
            return interaction.reply({
                content: ignored ? `${channel} no longer gives XP.` : `${channel} gives XP again.`,
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'ignore-role') {
            const role = interaction.options.getRole('role');
            const ignored = leveling.toggleIgnoredRole(guildId, role.id);
            return interaction.reply({
                content: ignored ? `Members with ${role} no longer earn XP.` : `Members with ${role} earn XP again.`,
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'multiplier-set' || sub === 'multiplier-remove') {
            const kind = interaction.options.getString('kind');
            const role = interaction.options.getRole('role');
            const channel = interaction.options.getChannel('channel');
            const target = kind === 'role' ? role : kind === 'channel' ? channel : null;

            if (kind !== 'global' && !target) {
                return interaction.reply({
                    content: kind === 'role' ? 'Pick a role.' : 'Pick a channel.',
                    flags: MessageFlags.Ephemeral
                });
            }

            const label = kind === 'global' ? 'the server' : `${target}`;

            if (sub === 'multiplier-remove') {
                return interaction.reply({
                    content: leveling.removeMultiplier(guildId, kind, target?.id) ? `Removed the multiplier for ${label}.` : `There is no multiplier for ${label}.`,
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: quiet
                });
            }

            const value = interaction.options.getNumber('value');
            leveling.setMultiplier(guildId, kind, target?.id, value);
            return interaction.reply({
                content: `XP for ${label} is now x${value}.`,
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'multipliers') {
            const rows = leveling.listMultipliers(guildId);
            const roles = leveling.ignoredRoles(guildId);
            const lines = rows.map(r => `${r.kind === 'global' ? 'Whole server' : r.kind === 'role' ? `<@&${r.target_id}>` : `<#${r.target_id}>`}: x${r.multiplier}`);

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'XP multipliers',
                    description: lines.length ? lines.join('\n') : 'No multipliers are set.',
                    fields: [{ name: 'Roles that earn no XP', value: roles.length ? roles.map(id => `<@&${id}>`).join(', ') : 'None' }]
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        const user = interaction.options.getUser('user');
        database.db.prepare('DELETE FROM xp_users WHERE guild_id = ? AND user_id = ?').run(guildId, user.id);
        return interaction.reply({
            content: `${user.username}'s XP was reset.`,
            flags: MessageFlags.Ephemeral
        });
    }
};
