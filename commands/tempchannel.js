const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const temp = require('../services/tempChannels');
const ui = require('../services/tempChannelsUI');
const badWords = require('../services/badWords');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const quiet = { parse: [] };
const unix = ms => Math.floor(ms / 1000);

module.exports = {
    data: new SlashCommandBuilder()
        .setName('tempchannel')
        .setDescription('Manage your temporary text channel, forum or announcement channel.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('rename').setDescription('Rename this channel.')
                .addStringOption(o => o.setName('name').setDescription('New name.').setRequired(true).setMaxLength(temp.MAX_NAME)))
        .addSubcommand(sub =>
            sub.setName('topic').setDescription('Change the topic.')
                .addStringOption(o => o.setName('text').setDescription('New topic. Leave empty to clear it.').setMaxLength(temp.MAX_TOPIC)))
        .addSubcommand(sub =>
            sub.setName('visibility').setDescription('Make the channel private or public.')
                .addStringOption(o => o.setName('mode').setDescription('Who can see it.').setRequired(true)
                    .addChoices({ name: 'Private, only invited members', value: 'private' }, { name: 'Public, anyone can read', value: 'public' })))
        .addSubcommand(sub =>
            sub.setName('add').setDescription('Let a member into the channel. The panel can add many at once.')
                .addUserOption(o => o.setName('user').setDescription('Member.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('remove').setDescription('Take a member out of the channel.')
                .addUserOption(o => o.setName('user').setDescription('Member.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('transfer').setDescription('Give the channel to another member.')
                .addUserOption(o => o.setName('user').setDescription('New owner.').setRequired(true)))
        .addSubcommand(sub => sub.setName('panel').setDescription('Post the control panel again, with add members and more.'))
        .addSubcommand(sub => sub.setName('info').setDescription('Details about this channel.'))
        .addSubcommand(sub => sub.setName('delete').setDescription('Delete this channel.'))
        .addSubcommand(sub => sub.setName('list').setDescription('Staff: every temporary channel in the server.'))
        .addSubcommand(sub => sub.setName('setup').setDescription('Staff: set up temporary channels.')),

    meta: {
        category: 'Community',
        usage: '/tempchannel rename <name>',
        examples: ['/tempchannel add user:@Sam', '/tempchannel visibility mode:public'],
        relatedCommands: ['hello', 'voice']
    },

    async execute(interaction) {
        const reply = (content, extra = {}) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet, ...extra });
        const sub = interaction.options.getSubcommand();

        if (sub === 'setup') return ui.openSetup(interaction);

        if (sub === 'list') {
            if (!canManage(interaction.member, PermissionFlagsBits.ManageChannels)) {
                return reply('You need the Manage Channels permission to see this list.');
            }

            const rows = temp.listForGuild(interaction.guildId);
            if (!rows.length) return reply('There are no temporary channels.');

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Temporary channels',
                    description: rows.slice(0, 40).map(r => `<#${r.channel_id}> - ${temp.TYPES[r.type].label.toLowerCase()}, <@${r.owner_id}>`).join('\n') + (rows.length > 40 ? `\nand ${rows.length - 40} more` : '')
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        const room = ui.roomFor(interaction.channel);
        if (!room) return reply('Run this inside a temporary channel.');

        const { channel, record } = room;

        if (!ui.canControl(interaction.member, record)) return reply('Only the owner of this channel can do that.');

        if (sub === 'panel') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            try {
                await ui.postChannelPanel(channel, record, await interaction.client.users.fetch(record.owner_id).catch(() => record.owner_id));
            } catch {
                return interaction.editReply({ content: 'I could not post the panel. Check that I can send messages in this channel.' });
            }

            return interaction.editReply({ content: 'The panel is posted.' });
        }

        if (sub === 'info') {
            const config = temp.getConfig(interaction.guildId);
            const isPrivate = channel.permissionOverwrites.cache.get(interaction.guild.roles.everyone.id)?.deny.has(PermissionFlagsBits.ViewChannel);
            const idleAt = config.inactivity_hours ? temp.lastActivity(channel, record) + config.inactivity_hours * 3600000 : null;

            return interaction.reply({
                embeds: [embeds.card({
                    title: channel.name,
                    fields: [
                        { name: 'Owner', value: `<@${record.owner_id}>`, inline: true },
                        { name: 'Type', value: temp.TYPES[record.type].label, inline: true },
                        { name: 'Visibility', value: isPrivate ? 'Private' : 'Public', inline: true },
                        { name: 'Created', value: `<t:${unix(record.created_at)}:R>`, inline: true },
                        { name: 'Invited members', value: String(temp.invitedIds(channel, record).length), inline: true },
                        { name: 'Removed', value: record.expires_at ? `<t:${unix(record.expires_at)}:R>` : idleAt ? `after no activity, <t:${unix(idleAt)}:R>` : 'Never', inline: true }
                    ]
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'delete') {
            await interaction.reply({ content: 'Deleting the channel.', flags: MessageFlags.Ephemeral });
            return temp.removeChannel(interaction.guild, record, `Deleted by ${interaction.user.tag ?? interaction.user.id}.`);
        }

        if (sub === 'rename') {
            const name = temp.sanitizeName(interaction.options.getString('name'));
            if (!name) return reply(ui.REASONS['bad-name']);
            if (badWords.match(interaction.guildId, name.replace(/[-_]+/g, ' '))) return reply(ui.REASONS['filtered-name']);

            try {
                await channel.setName(name, 'Renamed by the channel owner');
                require('../services/database').db.prepare('UPDATE temp_channels SET name=? WHERE channel_id=?').run(name, channel.id);
                return reply(`Renamed to ${channel}.`);
            } catch {
                return reply('Discord only allows a channel to be renamed twice every ten minutes. Try again later.');
            }
        }

        if (sub === 'topic') {
            const text = interaction.options.getString('text') ?? '';
            if (text && badWords.match(interaction.guildId, text)) return reply(ui.REASONS['filtered-name']);

            await channel.setTopic(text || null, 'Changed by the channel owner');
            return reply(text ? 'Topic updated.' : 'Topic cleared.');
        }

        if (sub === 'visibility') {
            const mode = interaction.options.getString('mode');
            await temp.setVisibility(channel, record, mode);
            return reply(mode === 'public'
                ? 'The channel is now public. Everyone can read it; only you and invited members can write.'
                : 'The channel is now private.');
        }

        // add / remove / transfer all need a real member
        const target = interaction.options.getMember('user');
        const user = interaction.options.getUser('user');

        if (!target) return reply('That person is not in this server.');
        if (user.bot) return reply('Bots cannot be added to temporary channels.');

        if (sub === 'add') {
            const result = await temp.invite(channel, record, user.id);
            return reply({
                owner: 'You already own this channel.',
                exists: `${user} is already in this channel.`,
                full: `A channel can have up to ${temp.MAX_INVITED} invited members.`,
                added: `${user} can now use this channel.`
            }[result]);
        }

        if (sub === 'remove') {
            const result = await temp.uninvite(channel, record, user.id);
            return reply({
                owner: 'You cannot remove the owner.',
                missing: `${user} was not added to this channel.`,
                removed: `${user} was removed from this channel.`
            }[result]);
        }

        // transfer
        if (user.id === record.owner_id) return reply('That member already owns this channel.');

        const limit = temp.getConfig(interaction.guildId).max_per_member;
        if (temp.listOwned(interaction.guildId, user.id).filter(r => interaction.guild.channels.cache.has(r.channel_id)).length >= limit) {
            return reply(`${user} already has the maximum number of temporary channels.`);
        }

        await temp.transfer(channel, record, user.id);
        return reply(`${user} now owns this channel.`);
    }
};
