'use strict';

// TEMPORARY CHANNELS - panels, setup screen and component handling
//
// Everything is identified by custom IDs starting with "oscar_tc:", so the
// panel, the channel controls and the setup screen keep working after a
// restart. The rules themselves live in services/tempChannels.js.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    ChannelSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
    ChannelType, EmbedBuilder, PermissionFlagsBits, MessageFlags
} = require('discord.js');

const temp = require('./tempChannels');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');
const log = require('../utils/logger');
const { e, parse } = require('../safety/src/utils/emojis');

const PREFIX = 'oscar_tc:';
const quiet = { parse: [] };
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet });

const REASONS = {
    'type-unavailable': 'That channel type is not available in this server right now.',
    'bad-name': 'Use letters, numbers, hyphens or underscores for the name.',
    'filtered-name': 'That name or topic is not allowed in this server.',
    'bot-permissions': 'I need the Manage Channels and Manage Roles permissions to create channels. Ask a server admin.',
    'category-missing': 'The category for temporary channels no longer exists. Ask a server admin to choose another.',
    'category-full': 'The category for temporary channels is full. Ask a server admin to make room.',
    failed: 'The channel could not be created. Try again, or ask a server admin to check my permissions.'
};

function reasonText(result) {
    if (result.reason === 'limit') {
        return `You can have ${result.limit} temporary channel${result.limit === 1 ? '' : 's'} at a time. Delete one first.`;
    }
    return REASONS[result.reason] ?? REASONS.failed;
}

const hours = value => (value ? `${value} hour${value === 1 ? '' : 's'}` : 'Never');

// Staff setup screen

function buildSetupScreen(guild) {
    const config = temp.getConfig(guild.id);
    const available = temp.availableTypes(guild, config);
    const enabled = config.types.split(',').filter(Boolean);

    const embed = embeds.card({
        title: 'Temporary Channels',
        description: 'Members create their own text channel, forum or announcement channel from a panel. ' +
            'Channels are removed automatically when they are no longer used.',
        fields: [
            { name: 'Category', value: config.category_id ? `<#${config.category_id}>` : 'None, channels are created at the top', inline: true },
            { name: 'Types', value: enabled.map(t => temp.TYPES[t].label + (available.includes(t) ? '' : ' (needs Community)')).join('\n') || 'None', inline: true },
            { name: 'Per member', value: String(config.max_per_member), inline: true },
            { name: 'Removed after no activity', value: hours(config.inactivity_hours), inline: true },
            { name: 'Maximum lifetime', value: hours(config.lifetime_hours), inline: true },
            { name: 'Default visibility', value: config.private_default ? 'Private' : 'Public, read only', inline: true },
            { name: 'Moderator role', value: config.moderator_role_id ? `<@&${config.moderator_role_id}>` : 'None', inline: true },
            { name: 'Log channel', value: config.log_channel_id ? `<#${config.log_channel_id}>` : 'None', inline: true }
        ]
    });

    const category = new ChannelSelectMenuBuilder()
        .setCustomId(`${PREFIX}cat`)
        .setPlaceholder('Category for new channels')
        .addChannelTypes(ChannelType.GuildCategory)
        .setMinValues(0).setMaxValues(1);

    const types = new StringSelectMenuBuilder()
        .setCustomId(`${PREFIX}types`)
        .setPlaceholder('Channel types members can create')
        .setMinValues(1).setMaxValues(3)
        .addOptions(Object.entries(temp.TYPES).map(([value, t]) =>
            new StringSelectMenuOptionBuilder()
                .setLabel(t.label).setValue(value)
                .setDescription(t.needsCommunity ? 'Needs Community enabled on the server' : 'Available on every server')
                .setDefault(enabled.includes(value))
        ));

    const moderator = new RoleSelectMenuBuilder()
        .setCustomId(`${PREFIX}mod`)
        .setPlaceholder('Moderator role that can see every temporary channel')
        .setMinValues(0).setMaxValues(1);

    const logChannel = new ChannelSelectMenuBuilder()
        .setCustomId(`${PREFIX}log`)
        .setPlaceholder('Log channel')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setMinValues(0).setMaxValues(1);

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${PREFIX}limits`).setLabel('Limits').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`${PREFIX}vis`).setLabel(config.private_default ? 'Default: private' : 'Default: public').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`${PREFIX}panel`).setLabel('Post panel').setStyle(ButtonStyle.Success)
    );

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(category),
            new ActionRowBuilder().addComponents(types),
            new ActionRowBuilder().addComponents(moderator),
            new ActionRowBuilder().addComponents(logChannel),
            buttons
        ]
    };
}

// First-time setup: one click does everything

function buildWelcomeScreen() {
    const embed = embeds.card({
        title: 'Set up temporary channels',
        description: 'Members create their own text channel, forum or announcement channel, and Oscar removes it when it is no longer used.\n\n' +
            '**Quick setup** creates a *Temporary Channels* category and a read-only **#create-a-channel** with the panel already posted. It takes one click.\n\n' +
            'Want to choose the category, limits and roles yourself? Use **Customize**.'
    });

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${PREFIX}quick`).setLabel('Quick setup').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`${PREFIX}custom`).setLabel('Customize').setStyle(ButtonStyle.Secondary)
        )]
    };
}

/** The screen /tempchannel setup opens: the welcome screen until something has been saved. */
const setupScreenFor = guild => (temp.isConfigured(guild.id) ? buildSetupScreen(guild) : buildWelcomeScreen());

const CATEGORY_NAME = 'Temporary Channels';
const PANEL_CHANNEL_NAME = 'create-a-channel';

/** Creates the category and the read-only panel channel, posts the panel and saves the category. */
async function quickSetup(guild) {
    const me = guild.members.me ?? await guild.members.fetchMe();
    if (!me.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles])) {
        return { ok: false, text: REASONS['bot-permissions'] };
    }

    const P = PermissionFlagsBits;
    const reason = 'Temporary channels quick setup';

    let category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === CATEGORY_NAME.toLowerCase());
    category ??= await guild.channels.create({ name: CATEGORY_NAME, type: ChannelType.GuildCategory, reason });

    const channel = await guild.channels.create({
        name: PANEL_CHANNEL_NAME,
        type: ChannelType.GuildText,
        parent: category.id,
        topic: 'Create your own temporary channel.',
        permissionOverwrites: [
            {
                id: guild.roles.everyone.id,
                allow: [P.ViewChannel, P.ReadMessageHistory],
                deny: [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads]
            },
            { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory] }
        ],
        reason
    });

    temp.setConfig(guild.id, { category_id: category.id });
    await channel.send(buildPanel(guild));

    return { ok: true, channel, category };
}

// The creator panel posted for members

function buildPanel(guild) {
    const config = temp.getConfig(guild.id);
    const available = temp.availableTypes(guild, config);

    const lines = [
        { emoji: 'user', text: `Up to ${config.max_per_member} channel${config.max_per_member === 1 ? '' : 's'} per member.` },
        config.inactivity_hours ? { emoji: 'timeout', text: `Removed after ${hours(config.inactivity_hours)} without activity.` } : null,
        config.lifetime_hours ? { emoji: 'calendar', text: `Maximum lifetime: ${hours(config.lifetime_hours)}.` } : null,
        { emoji: config.private_default ? 'lock' : 'globe', text: config.private_default ? 'Private by default. Invite members or switch to public.' : 'Public and read-only by default. Choose who can write.' }
    ].filter(Boolean);

    const embed = embeds.card({
        title: `${e('chat')} Create a temporary channel`,
        description: `Create a space of your own. You control its name, topic, visibility and invited members.\n\n${lines.map(line => `${e(line.emoji)} ${line.text}`).join('\n')}`
    });

    const components = [];

    if (available.length) {
        components.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`${PREFIX}create`)
                .setPlaceholder('Choose a channel type')
                .addOptions(available.map(value => {
                    const option = new StringSelectMenuOptionBuilder()
                        .setLabel(temp.TYPES[value].label)
                        .setValue(value);
                    const emoji = parse(e(value === 'text' ? 'chat' : value === 'forum' ? 'users' : 'globe'));
                    if (emoji) option.setEmoji(emoji);
                    return option;
                }))
        ));
    }

    return { embeds: [embed], components, allowedMentions: quiet };
}

// The controls posted inside every new temporary channel

const emojiFor = name => parse(e(name));

function button(id, label, style, emojiName) {
    const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
    const emoji = emojiName ? emojiFor(emojiName) : null;
    if (emoji) b.setEmoji(emoji);
    return b;
}

const MAX_ADD_AT_ONCE = 25;

function buildChannelPanel(record, owner, channel = null) {
    const config = temp.getConfig(record.guild_id);
    const everyone = channel?.guild?.roles?.everyone?.id;
    const isPrivate = everyone ? channel.permissionOverwrites?.cache?.get(everyone)?.deny?.has(PermissionFlagsBits.ViewChannel) : null;

    const lines = [
        isPrivate === null ? null : `Visibility: **${isPrivate ? 'Private' : 'Public, read only'}**`,
        config.inactivity_hours ? `Removed after **${hours(config.inactivity_hours)}** without activity.` : null,
        record.expires_at ? `Ends <t:${Math.floor(record.expires_at / 1000)}:R>.` : null
    ].filter(Boolean);

    const embed = embeds.card({
        title: `${e('settings')} Channel controls`,
        description: 'Only the owner and server staff can use these controls.\n\n' +
            '**Add people:** choose as many members as you like from the first menu.\n' +
            '**Everything else:** use the buttons below.' +
            (lines.length ? `\n\n${lines.join('\n')}` : '')
    });

    const id = action => `${PREFIX}ctl:${record.channel_id}:${action}`;

    const add = new UserSelectMenuBuilder()
        .setCustomId(id('add'))
        .setPlaceholder('Add members. Choose as many as you like')
        .setMinValues(1)
        .setMaxValues(MAX_ADD_AT_ONCE);

    const row = new ActionRowBuilder().addComponents(
        button(id('members'), 'Members', ButtonStyle.Secondary, 'users'),
        button(id('rename'), 'Rename', ButtonStyle.Secondary, 'note'),
        button(id('topic'), 'Topic', ButtonStyle.Secondary, 'chat'),
        button(id('vis'), 'Visibility', ButtonStyle.Secondary, 'lock'),
        button(id('delete'), 'Delete', ButtonStyle.Danger, 'purge')
    );

    return { embeds: [embed], components: [new ActionRowBuilder().addComponents(add), row], allowedMentions: quiet };
}

/**
 * Puts the controls where the owner will see them first: the first message of a
 * text or announcement channel, or a pinned post inside a forum.
 */
async function postChannelPanel(channel, record, owner) {
    const payload = buildChannelPanel(record, owner, channel);

    if (record.type === 'forum') {
        const post = await channel.threads.create({
            name: 'Channel controls',
            autoArchiveDuration: 10080,
            message: payload,
            reason: 'Temporary channel controls'
        });
        await post.pin?.('Temporary channel controls').catch(() => {});
        return post;
    }

    return channel.send(payload);
}

function membersScreen(channel, record, note = null) {
    const invited = temp.invitedIds(channel, record);
    const listed = invited.slice(0, 40).map(id => `<@${id}>`).join(' ');

    const embed = embeds.card({
        title: 'Members',
        description: `Owner: <@${record.owner_id}>\n\n` +
            (invited.length ? `${invited.length} added of ${temp.MAX_INVITED} allowed:\n${listed}` : 'No one has been added yet. Use the menu in the panel to add people.')
    });

    const components = [];

    if (invited.length) {
        components.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`${PREFIX}mrm:${record.channel_id}`)
                .setPlaceholder('Remove members')
                .setMinValues(1)
                .setMaxValues(Math.min(invited.length, 25))
                .addOptions(invited.slice(0, 25).map(id => new StringSelectMenuOptionBuilder()
                    .setLabel((channel.guild.members.cache.get(id)?.displayName ?? id).slice(0, 100))
                    .setValue(id)))
        ));
    }

    components.push(new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
            .setCustomId(`${PREFIX}mxf:${record.channel_id}`)
            .setPlaceholder('Give this channel to someone else')
            .setMinValues(1)
            .setMaxValues(1)
    ));

    return { content: note ?? undefined, embeds: [embed], components, allowedMentions: quiet };
}

// Forms

function newForm(type) {
    return new ModalBuilder().setCustomId(`${PREFIX}new:${type}`).setTitle(`New ${temp.TYPES[type].label.toLowerCase()}`).addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('name').setLabel('Name').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(temp.MAX_NAME).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('topic').setLabel('Topic (optional)').setStyle(TextInputStyle.Paragraph).setMaxLength(temp.MAX_TOPIC).setRequired(false)
        )
    );
}

function renameForm(channelId, current) {
    return new ModalBuilder().setCustomId(`${PREFIX}rename:${channelId}`).setTitle('Rename channel').addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('name').setLabel('New name').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(temp.MAX_NAME).setRequired(true).setValue(String(current).slice(0, temp.MAX_NAME))
        )
    );
}

function topicForm(channelId, current) {
    return new ModalBuilder().setCustomId(`${PREFIX}topic:${channelId}`).setTitle('Channel topic').addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('text').setLabel('Topic (leave empty to clear)').setStyle(TextInputStyle.Paragraph).setMaxLength(temp.MAX_TOPIC).setRequired(false).setValue(String(current ?? '').slice(0, temp.MAX_TOPIC))
        )
    );
}

function limitsForm(config) {
    const field = (id, label, value) => new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(3).setRequired(true).setValue(String(value))
    );

    return new ModalBuilder().setCustomId(`${PREFIX}limitsform`).setTitle('Temporary channel limits').addComponents(
        field('max', 'Channels per member (1 to 5)', config.max_per_member),
        field('idle', 'Hours without activity before removal (0 = never)', config.inactivity_hours),
        field('life', 'Maximum lifetime in hours (0 = no limit)', config.lifetime_hours)
    );
}

function parseLimits(values) {
    const parsed = {};

    for (const [key, raw, min, max] of [
        ['max_per_member', values.max, 1, 5],
        ['inactivity_hours', values.idle, 0, 720],
        ['lifetime_hours', values.life, 0, 720]
    ]) {
        const text = String(raw ?? '').trim();
        if (!/^\d+$/.test(text)) return { error: 'Use whole numbers only.' };

        const n = Number(text);
        if (n < min || n > max) return { error: `${key === 'max_per_member' ? 'Channels per member' : key === 'inactivity_hours' ? 'Inactivity hours' : 'Lifetime hours'} must be between ${min} and ${max}.` };

        parsed[key] = n;
    }

    return { values: parsed };
}

// Helpers

const isFromMessage = interaction => interaction.isMessageComponent?.() || interaction.isFromMessage?.();

async function showScreen(interaction, payload) {
    if (isFromMessage(interaction)) return interaction.update(payload);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

/** The temporary channel a command or button refers to (a forum post counts as its forum). */
function roomFor(channel) {
    const base = channel?.isThread?.() ? channel.parent : channel;
    const record = base ? temp.get(base.id) : null;
    return record ? { channel: base, record } : null;
}

const canControl = (member, record) => temp.isOwner(record, member.id) || canManage(member, PermissionFlagsBits.ManageChannels);

// Handling

async function openSetup(interaction) {
    if (!canManage(interaction.member)) return interaction.reply(ephemeral('You need the Manage Server permission to set this up.'));
    return showScreen(interaction, setupScreenFor(interaction.guild));
}

async function handleStaff(interaction, action) {
    if (!canManage(interaction.member)) return interaction.reply(ephemeral('You need the Manage Server permission to change this.'));

    const guildId = interaction.guildId;
    const config = temp.getConfig(guildId);

    switch (action) {
        case 'setup':
            return showScreen(interaction, setupScreenFor(interaction.guild));
        case 'custom':
            return showScreen(interaction, buildSetupScreen(interaction.guild));
        case 'quick': {
            // Creating channels takes longer than the three second window.
            await interaction.deferUpdate();

            try {
                const done = await quickSetup(interaction.guild);
                if (!done.ok) return interaction.editReply({ content: done.text, ...buildWelcomeScreen() });

                return interaction.editReply({
                    ...buildSetupScreen(interaction.guild),
                    content: `Done. Members can now create channels from ${done.channel}. Use the menus below if you want to change anything.`
                });
            } catch (error) {
                log.error('Temporary channel quick setup failed', error);
                return interaction.editReply({
                    ...buildWelcomeScreen(),
                    content: 'I could not finish the setup. Check that I have Manage Channels and Manage Roles, then try again.'
                });
            }
        }
        case 'cat':
            temp.setConfig(guildId, { category_id: interaction.values[0] ?? null });
            break;
        case 'mod':
            temp.setConfig(guildId, { moderator_role_id: interaction.values[0] ?? null });
            break;
        case 'log':
            temp.setConfig(guildId, { log_channel_id: interaction.values[0] ?? null });
            break;
        case 'types':
            temp.setConfig(guildId, { types: interaction.values.join(',') });
            break;
        case 'vis':
            temp.setConfig(guildId, { private_default: config.private_default ? 0 : 1 });
            break;
        case 'limits':
            return interaction.showModal(limitsForm(config));
        case 'limitsform': {
            const parsed = parseLimits({
                max: interaction.fields.getTextInputValue('max'),
                idle: interaction.fields.getTextInputValue('idle'),
                life: interaction.fields.getTextInputValue('life')
            });
            if (parsed.error) return interaction.reply(ephemeral(parsed.error));
            temp.setConfig(guildId, parsed.values);
            break;
        }
        case 'panel':
            return interaction.update({
                embeds: [embeds.card({ title: 'Post the panel', description: 'Choose the channel where members will create their channels.' })],
                components: [
                    new ActionRowBuilder().addComponents(
                        new ChannelSelectMenuBuilder().setCustomId(`${PREFIX}panelch`).setPlaceholder('Channel for the panel')
                            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1)
                    ),
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(`${PREFIX}setup`).setLabel('Back').setStyle(ButtonStyle.Secondary)
                    )
                ]
            });
        case 'panelch': {
            // A channel.send() can take longer than Discord's interaction
            // acknowledgement window. Acknowledge the component first, then
            // edit the original ephemeral setup message with the result.
            await interaction.deferUpdate();

            try {
                const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
                if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
                    return interaction.editReply({
                        content: 'That destination channel is no longer available. Choose another channel.',
                        ...buildSetupScreen(interaction.guild)
                    });
                }

                const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
                const mine = channel.permissionsFor(botMember);
                if (!mine?.has([
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.EmbedLinks
                ])) {
                    return interaction.editReply({
                        content: `I need View Channel, Send Messages and Embed Links in ${channel}.`,
                        ...buildSetupScreen(interaction.guild)
                    });
                }

                await channel.send(buildPanel(interaction.guild));
                return interaction.editReply({
                    ...buildSetupScreen(interaction.guild),
                    content: `Panel posted successfully in ${channel}.`
                });
            } catch (error) {
                log.error('Could not complete temporary channel panel posting', error);
                return interaction.editReply({
                    ...buildSetupScreen(interaction.guild),
                    content: 'I could not post the panel. Check my channel permissions and try again.'
                });
            }
        }
        default:
            return interaction.reply(ephemeral('That action is not available.'));
    }

    // Settings changed: redraw the screen. A form opened from the screen updates it too.
    return showScreen(interaction, buildSetupScreen(interaction.guild));
}

async function handleCreate(interaction) {
    const type = interaction.values[0];
    const config = temp.getConfig(interaction.guildId);

    if (!temp.availableTypes(interaction.guild, config).includes(type)) {
        return interaction.reply(ephemeral(REASONS['type-unavailable']));
    }

    const owned = temp.listOwned(interaction.guildId, interaction.user.id)
        .filter(r => interaction.guild.channels.cache.has(r.channel_id));

    if (owned.length >= config.max_per_member) {
        return interaction.reply(ephemeral(reasonText({ reason: 'limit', limit: config.max_per_member })));
    }

    return interaction.showModal(newForm(type));
}

async function handleNewForm(interaction, type) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await temp.createChannel({
        guild: interaction.guild,
        member: interaction.member,
        type,
        name: interaction.fields.getTextInputValue('name'),
        topic: interaction.fields.getTextInputValue('topic').trim() || null
    });

    if (!result.ok) return interaction.editReply({ content: reasonText(result) });

    // Every new channel gets its control panel straight away.
    await postChannelPanel(result.channel, result.record, interaction.user).catch(error => {
        log.warn('Could not post the temporary channel panel', { error: error.message });
    });

    return interaction.editReply({ content: `Your channel is ready: ${result.channel}` });
}

async function handleControl(interaction, channelId, action) {
    const record = temp.get(channelId);
    const channel = interaction.guild.channels.cache.get(channelId);

    if (!record || !channel) return interaction.reply(ephemeral('This channel is no longer managed here.'));
    if (!canControl(interaction.member, record)) return interaction.reply(ephemeral('Only the owner of this channel can do that.'));

    if (action === 'rename') return interaction.showModal(renameForm(channelId, channel.name));
    if (action === 'topic') return interaction.showModal(topicForm(channelId, channel.topic));
    if (action === 'members') return interaction.reply({ ...membersScreen(channel, record), flags: MessageFlags.Ephemeral });

    if (action === 'vis') {
        const everyone = interaction.guild.roles.everyone.id;
        const isPrivate = channel.permissionOverwrites.cache.get(everyone)?.deny.has(PermissionFlagsBits.ViewChannel);
        await temp.setVisibility(channel, record, isPrivate ? 'public' : 'private');
        return interaction.reply(ephemeral(isPrivate ? 'This channel is now public. Everyone can read it; only you and invited members can write.' : 'This channel is now private.'));
    }

    if (action === 'delete') {
        return interaction.reply({
            content: `Delete ${channel}? This cannot be undone.`,
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`${PREFIX}confirm:${channelId}`).setLabel('Delete channel').setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId(`${PREFIX}cancel`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
            )],
            flags: MessageFlags.Ephemeral,
            allowedMentions: quiet
        });
    }

    return interaction.reply(ephemeral('That action is not available.'));
}

async function handleConfirm(interaction, channelId) {
    const record = temp.get(channelId);
    if (!record) return interaction.update({ content: 'This channel was already removed.', components: [] });
    if (!canControl(interaction.member, record)) return interaction.update({ content: 'Only the owner of this channel can do that.', components: [] });

    await interaction.update({ content: 'Deleting the channel.', components: [] });
    await temp.removeChannel(interaction.guild, record, `Deleted by ${interaction.user.tag ?? interaction.user.id}.`);
}

async function handleRename(interaction, channelId) {
    const record = temp.get(channelId);
    const channel = interaction.guild.channels.cache.get(channelId);

    if (!record || !channel) return interaction.reply(ephemeral('This channel is no longer managed here.'));
    if (!canControl(interaction.member, record)) return interaction.reply(ephemeral('Only the owner of this channel can do that.'));

    const name = temp.sanitizeName(interaction.fields.getTextInputValue('name'));
    if (!name) return interaction.reply(ephemeral(REASONS['bad-name']));

    const badWords = require('./badWords');
    if (badWords.match(interaction.guildId, name.replace(/[-_]+/g, ' '))) return interaction.reply(ephemeral(REASONS['filtered-name']));

    try {
        await channel.setName(name, 'Renamed by the channel owner');
        db_updateName(channelId, name);
        return interaction.reply(ephemeral(`Renamed to ${channel}.`));
    } catch (error) {
        return interaction.reply(ephemeral('Discord only allows a channel to be renamed twice every ten minutes. Try again later.'));
    }
}

// Adding, removing and handing over members

async function guardedRoom(interaction, channelId) {
    const record = temp.get(channelId);
    const channel = interaction.guild.channels.cache.get(channelId);

    if (!record || !channel) {
        await interaction.reply(ephemeral('This channel is no longer managed here.'));
        return null;
    }

    if (!canControl(interaction.member, record)) {
        await interaction.reply(ephemeral('Only the owner of this channel can do that.'));
        return null;
    }

    return { record, channel };
}

async function handleAddMembers(interaction, channelId) {
    const room = await guardedRoom(interaction, channelId);
    if (!room) return;

    const { record, channel } = room;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const tally = { added: [], exists: 0, owner: 0, bots: 0, missing: 0, full: 0 };

    for (const id of interaction.values) {
        const member = interaction.members?.get?.(id) ?? interaction.guild.members.cache.get(id)
            ?? await interaction.guild.members.fetch(id).catch(() => null);

        if (!member) { tally.missing += 1; continue; }
        if (member.user?.bot) { tally.bots += 1; continue; }

        const result = await temp.invite(channel, record, id);
        if (result === 'added') tally.added.push(id);
        else tally[result] += 1;
    }

    // Tell the new members where they have been added, so they can find it.
    if (tally.added.length && record.type !== 'forum') {
        await channel.send({
            content: `${tally.added.map(id => `<@${id}>`).join(' ')} ${tally.added.length === 1 ? 'was' : 'were'} added to this channel.`,
            allowedMentions: { users: tally.added }
        }).catch(() => {});
    }

    const notes = [
        tally.exists && `${tally.exists} already in the channel`,
        tally.owner && 'the owner is always in the channel',
        tally.bots && `${tally.bots} bot${tally.bots === 1 ? '' : 's'} skipped`,
        tally.missing && `${tally.missing} not in this server`,
        tally.full && `${tally.full} not added, the limit is ${temp.MAX_INVITED} members`
    ].filter(Boolean);

    const head = tally.added.length ? `Added ${tally.added.length} member${tally.added.length === 1 ? '' : 's'}.` : 'No one was added.';
    return interaction.editReply({ content: notes.length ? `${head} Skipped: ${notes.join(', ')}.` : head, allowedMentions: quiet });
}

async function handleRemoveMembers(interaction, channelId) {
    const room = await guardedRoom(interaction, channelId);
    if (!room) return;

    const { record, channel } = room;
    let removed = 0;

    for (const id of interaction.values) {
        if (await temp.uninvite(channel, record, id) === 'removed') removed += 1;
    }

    return interaction.update(membersScreen(channel, record, removed ? `Removed ${removed} member${removed === 1 ? '' : 's'}.` : 'No one was removed.'));
}

async function handleTransfer(interaction, channelId) {
    const room = await guardedRoom(interaction, channelId);
    if (!room) return;

    const { record, channel } = room;
    const id = interaction.values[0];
    const member = interaction.members?.get?.(id) ?? interaction.guild.members.cache.get(id)
        ?? await interaction.guild.members.fetch(id).catch(() => null);

    const stop = text => interaction.update({ ...membersScreen(channel, record), content: text });

    if (!member) return stop('That person is not in this server.');
    if (member.user?.bot) return stop('Bots cannot own temporary channels.');
    if (id === record.owner_id) return stop('That member already owns this channel.');

    const limit = temp.getConfig(interaction.guildId).max_per_member;
    if (temp.listOwned(interaction.guildId, id).filter(r => interaction.guild.channels.cache.has(r.channel_id)).length >= limit) {
        return stop(`<@${id}> already has the maximum number of temporary channels.`);
    }

    await temp.transfer(channel, record, id);
    return interaction.update({ content: `<@${id}> now owns this channel.`, embeds: [], components: [], allowedMentions: quiet });
}

async function handleTopicForm(interaction, channelId) {
    const room = await guardedRoom(interaction, channelId);
    if (!room) return;

    const text = interaction.fields.getTextInputValue('text').trim();
    if (text && require('./badWords').match(interaction.guildId, text)) return interaction.reply(ephemeral(REASONS['filtered-name']));

    await room.channel.setTopic(text || null, 'Changed by the channel owner');
    return interaction.reply(ephemeral(text ? 'Topic updated.' : 'Topic cleared.'));
}

function db_updateName(channelId, name) {
    require('./database').db.prepare('UPDATE temp_channels SET name=? WHERE channel_id=?').run(name, channelId);
}

/** Entry point from the component router. */
async function handle(interaction) {
    const [, action, a, b] = interaction.customId.split(':');

    if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));

    if (interaction.isStringSelectMenu?.() && action === 'create') return handleCreate(interaction);
    if (interaction.isModalSubmit?.() && action === 'new') return handleNewForm(interaction, a);
    if (interaction.isModalSubmit?.() && action === 'rename') return handleRename(interaction, a);
    if (interaction.isUserSelectMenu?.() && action === 'ctl' && b === 'add') return handleAddMembers(interaction, a);
    if (interaction.isStringSelectMenu?.() && action === 'mrm') return handleRemoveMembers(interaction, a);
    if (interaction.isUserSelectMenu?.() && action === 'mxf') return handleTransfer(interaction, a);
    if (interaction.isModalSubmit?.() && action === 'topic') return handleTopicForm(interaction, a);
    if (interaction.isButton?.() && action === 'ctl') return handleControl(interaction, a, b);
    if (interaction.isButton?.() && action === 'confirm') return handleConfirm(interaction, a);
    if (interaction.isButton?.() && action === 'cancel') return interaction.update({ content: 'Cancelled.', components: [] });

    return handleStaff(interaction, action);
}

module.exports = {
    PREFIX, REASONS, reasonText, buildSetupScreen, buildWelcomeScreen, buildPanel, buildChannelPanel, postChannelPanel, membersScreen, quickSetup, newForm, parseLimits,
    roomFor, canControl, openSetup, handle
};
