'use strict';

// Dynamic voice - setup / configuration UI (used by /hello)
//
// This module is purely an interactive UI layer on top of the
// existing Dynamic Voice / TempVoice backend (services/voiceDb.js).
// It does not introduce a new database, a new interaction router,
// or a new permission system - it reads/writes through the same
// voiceDb helpers /voice-setup already uses, and is dispatched from
// the existing events/interactionCreate.js router via the existing
// oscar_voice_btn: / oscar_voice_sel: component ID families (using a
// "dv_" action prefix so it can be told apart from the per-channel
// control panel handled by services/voiceHub.js).
//
// services/voiceHub.js itself is intentionally left untouched.
//

const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ChannelSelectMenuBuilder,
    ChannelType,
    MessageFlags
} = require('discord.js');

const voiceDb = require('./voiceDb');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');
const log = require('../utils/logger');

// Matches the Dynamic Voice system's own "open"/active accent color
// (services/voiceHub.js COLOR_OPEN), so the new setup UI visually
// belongs to the same feature rather than looking like a separate bot.
const ACCENT = 0x22C55E;
const ACCENT_DANGER = 0xEF4444;

const ADD_VALUE = '__add_creator_channel__';
const FOOTER = 'Oscar';

// Shared helpers

// Every configured "Join to Create" channel for a guild, primary hub
// first, de-duplicated. Reuses the existing voiceDb data shape
// (voice_settings.hub_channel_id + voice_settings.creator_channels)
// instead of adding a new table.
function configuredChannelIds(guildId) {
    const settings = voiceDb.getSettings(guildId);
    const extra = voiceDb.creatorChannels(guildId);
    const ids = [];

    if (settings.hub_channel_id) {
        ids.push(settings.hub_channel_id);
    }

    for (const id of extra) {
        if (!ids.includes(id)) {
            ids.push(id);
        }
    }

    return ids;
}

function resolveChannel(guild, channelId) {
    return guild.channels.cache.get(channelId) || null;
}

function isAdmin(interaction) {
    return canManage(interaction.member);
}

async function denyNotAdmin(interaction) {
    const payload = {
        embeds: [embeds.error(
            'Missing permissions',
            'You need the **Manage Server** permission to configure the Dynamic Voice system.'
        )],
        components: [],
        flags: MessageFlags.Ephemeral
    };

    try {
        if (interaction.replied || interaction.deferred) {
            return await interaction.editReply(payload);
        }

        return await interaction.reply(payload);
    } catch (error) {
        log.error('Failed to send Dynamic Voice permission denial', error);
    }
}

function backRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('oscar_voice_btn:dv_channel_back')
            .setLabel('Back')
            .setStyle(ButtonStyle.Secondary)
    );
}

// /hello - get started

function getStartedPayload() {
    const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setTitle('Get started with Oscar')
        .setDescription(
            'Two systems let members create their own space. Set up the ones you want.\n\n' +
            '**Dynamic Voice**\n' +
            'Members join a "Join to Create" voice channel and get a temporary voice channel of their own, ' +
            'with controls to lock it, invite or block members and transfer ownership.\n\n' +
            '**Temporary Channels**\n' +
            'Members create a temporary text channel, forum or announcement channel from a panel. ' +
            'They own it, invite who they want, and it is removed automatically when it goes quiet.'
        );

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('oscar_voice_btn:dv_setup')
            .setLabel('Dynamic Voice setup')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId('oscar_tc:setup')
            .setLabel('Temporary Channels setup')
            .setStyle(ButtonStyle.Success)
    );

    return { embeds: [embed], components: [row] };
}

// Dynamic voice configuration screens

function buildConfigScreen(guild) {
    const ids = configuredChannelIds(guild.id);

    return ids.length
        ? buildChannelListScreen(guild, ids)
        : buildGetStartedFlow();
}

// No Creator Channel configured at all yet - this is the
// "detect-or-create" entry point: the very next channel picked here
// is created as the primary Join to Create channel automatically, so
// the administrator never has to run a separate "create" step first.
function buildGetStartedFlow() {
    const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setTitle('Dynamic Voice Setup')
        .setDescription(
            'No Join to Create channel is configured yet for this server.\n\n' +
            'Select an existing voice channel below - members who join it will automatically get their own ' +
            'temporary voice channel.'
        );

    const select = new ChannelSelectMenuBuilder()
        .setCustomId('oscar_voice_sel:dv_add_channel')
        .setPlaceholder('Select a voice channel to use as Join to Create')
        .addChannelTypes(ChannelType.GuildVoice)
        .setMinValues(1)
        .setMaxValues(1);

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(select)]
    };
}

// One or more Creator Channels already exist - show them and let the
// administrator pick one to edit, or add another.
function buildChannelListScreen(guild, ids) {
    const settings = voiceDb.getSettings(guild.id);

    // Keep at most 24 real entries so the trailing "Add Another Temp
    // Voice" option always fits within Discord's 25-option limit.
    const shown = ids.slice(0, 24);

    const lines = shown.map(id => {
        const channel = resolveChannel(guild, id);
        const isPrimary = settings.hub_channel_id === id;
        const label = channel ? `${channel}` : '*Deleted channel*';
        return `${label}${isPrimary ? ' - Primary' : ''}`;
    });

    const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setTitle('Dynamic Voice Configuration')
        .setDescription(
            'This setting lets you create and manage multiple "Join to Create" voice channels, ' +
            'so members get their own temporary voice channel when they join one.\n\n' +
            '**Configured Creator Channels:**\n' + lines.join('\n')
        );

    const options = shown.map(id => {
        const channel = resolveChannel(guild, id);
        const name = channel ? channel.name.slice(0, 100) : `Deleted channel (${id})`.slice(0, 100);

        return new StringSelectMenuOptionBuilder()
            .setLabel(name)
            .setValue(id)
            .setDescription(
                (settings.hub_channel_id === id ? 'Primary Join to Create channel' : 'Additional Creator Channel')
                    .slice(0, 100)
            );
    });

    options.push(
        new StringSelectMenuOptionBuilder()
            .setLabel('Add Another Temp Voice')
            .setValue(ADD_VALUE)
            .setDescription('Configure another Join to Create channel')
    );

    const select = new StringSelectMenuBuilder()
        .setCustomId('oscar_voice_sel:dv_select_channel')
        .setPlaceholder('Select a Creator Channel to modify')
        .addOptions(options);

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(select)]
    };
}

function buildAddChannelScreen() {
    const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setTitle('Add Another Temp Voice')
        .setDescription(
            'Select a voice channel to use as another Join to Create channel. Members who join it will get their ' +
            'own temporary voice channel, separate from your other Creator Channels.'
        );

    const select = new ChannelSelectMenuBuilder()
        .setCustomId('oscar_voice_sel:dv_add_channel')
        .setPlaceholder('Select a voice channel')
        .addChannelTypes(ChannelType.GuildVoice)
        .setMinValues(1)
        .setMaxValues(1);

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(select), backRow()]
    };
}

function buildChannelDetailScreen(guild, channelId) {
    const settings = voiceDb.getSettings(guild.id);
    const channel = resolveChannel(guild, channelId);
    const isPrimary = settings.hub_channel_id === channelId;
    const exists = !!channel;

    const embed = new EmbedBuilder()
        .setColor(exists ? ACCENT : ACCENT_DANGER)
        .setTitle('Creator Channel')
        .setDescription(
            exists
                ? `${channel} is currently configured as ${isPrimary ? 'the **primary**' : 'an **additional**'} ` +
                  'Join to Create channel.'
                : 'The voice channel behind this Creator Channel has been deleted. It can only be removed from ' +
                  'the configuration below.'
        );

    const buttons = [];

    if (exists && !isPrimary) {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`oscar_voice_btn:dv_set_primary:${channelId}`)
                .setLabel('Set as Primary')
                .setStyle(ButtonStyle.Secondary)
        );
    }

    buttons.push(
        new ButtonBuilder()
            .setCustomId(`oscar_voice_btn:dv_remove_channel:${channelId}`)
            .setLabel('Remove Creator Channel')
            .setStyle(ButtonStyle.Danger)
    );

    buttons.push(
        new ButtonBuilder()
            .setCustomId('oscar_voice_btn:dv_channel_back')
            .setLabel('Back')
            .setStyle(ButtonStyle.Secondary)
    );

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(...buttons)]
    };
}

function alreadyConfiguredScreen(channelId) {
    const embed = embeds.info(
        'Already configured',
        `<#${channelId}> is already configured as a Creator Channel.`
    );

    return { embeds: [embed], components: [backRow()] };
}

// Mutations

async function addChannel(interaction, channelId) {
    const guild = interaction.guild;
    const settings = voiceDb.getSettings(guild.id);
    const existing = configuredChannelIds(guild.id);

    if (existing.includes(channelId)) {
        return interaction.update(alreadyConfiguredScreen(channelId));
    }

    const channel = interaction.channels?.first() || resolveChannel(guild, channelId);

    // Detect-or-create: the very first Creator Channel a guild
    // configures becomes the primary hub automatically. Every
    // subsequent one goes through the existing addCreatorChannel()
    // mechanism (voice_settings.creator_channels), which already
    // de-duplicates internally.
    if (!settings.hub_channel_id) {
        voiceDb.setSettings(guild.id, {
            hub_channel_id: channelId,
            category_id: settings.category_id || channel?.parentId || null
        });
    } else {
        voiceDb.addCreatorChannel(guild.id, channelId);
    }

    await interaction.update(buildConfigScreen(guild));

    return interaction.followUp({
        content: `${channel ? channel : `<#${channelId}>`} is now configured as a Creator Channel.`,
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
}

async function setPrimary(interaction, channelId) {
    const guild = interaction.guild;
    const settings = voiceDb.getSettings(guild.id);

    if (settings.hub_channel_id === channelId) {
        return interaction.update(buildChannelDetailScreen(guild, channelId));
    }

    const previousPrimary = settings.hub_channel_id;

    // Demote the previous primary into the extras list first so it
    // keeps working as a Creator Channel instead of disappearing.
    if (previousPrimary) {
        voiceDb.addCreatorChannel(guild.id, previousPrimary);
    }

    voiceDb.removeCreatorChannel(guild.id, channelId);
    voiceDb.setSettings(guild.id, { hub_channel_id: channelId });

    await interaction.update(buildChannelDetailScreen(guild, channelId));

    return interaction.followUp({
        content: `<#${channelId}> is now the primary Join to Create channel.`,
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
}

async function removeChannel(interaction, channelId) {
    const guild = interaction.guild;
    const settings = voiceDb.getSettings(guild.id);

    // isHubChannel() in voiceDb checks both hub_channel_id and
    // creator_channels, so clearing hub_channel_id here never breaks
    // any remaining creator channels - they keep working on their own.
    if (settings.hub_channel_id === channelId) {
        voiceDb.setSettings(guild.id, { hub_channel_id: null });
    }

    voiceDb.removeCreatorChannel(guild.id, channelId);

    await interaction.update(buildConfigScreen(guild));

    return interaction.followUp({
        content: `<#${channelId}> was removed from Creator Channels.`,
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
}

// Interaction entrypoint

async function handleButton(interaction) {
    const [, action, extra] = interaction.customId.split(':');

    switch (action) {
        case 'dv_setup':
            return interaction.reply({ ...buildConfigScreen(interaction.guild), flags: MessageFlags.Ephemeral });

        case 'dv_channel_back':
            return interaction.update(buildConfigScreen(interaction.guild));

        case 'dv_set_primary':
            return setPrimary(interaction, extra);

        case 'dv_remove_channel':
            return removeChannel(interaction, extra);

        default:
            return;
    }
}

async function handleStringSelect(interaction) {
    const value = interaction.values[0];

    if (value === ADD_VALUE) {
        return interaction.update(buildAddChannelScreen());
    }

    return interaction.update(buildChannelDetailScreen(interaction.guild, value));
}

async function handleChannelSelect(interaction) {
    const [, action] = interaction.customId.split(':');

    if (action !== 'dv_add_channel') return;

    return addChannel(interaction, interaction.values[0]);
}

async function handleInteraction(interaction) {
    if (!isAdmin(interaction)) {
        return denyNotAdmin(interaction);
    }

    try {
        if (interaction.isButton()) {
            return await handleButton(interaction);
        }

        if (interaction.isStringSelectMenu()) {
            return await handleStringSelect(interaction);
        }

        if (interaction.isChannelSelectMenu()) {
            return await handleChannelSelect(interaction);
        }
    } catch (error) {
        log.error(`Dynamic Voice setup UI interaction ${interaction.customId} failed`, error);

        const payload = {
            content: 'Something went wrong while updating the Dynamic Voice configuration. Please try again.',
            embeds: [],
            components: [],
            flags: MessageFlags.Ephemeral
        };

        try {
            if (interaction.replied || interaction.deferred) {
                await interaction.editReply(payload);
            } else {
                await interaction.reply(payload);
            }
        } catch {
            // Interaction likely expired (e.g. the channel it referred
            // to was deleted mid-flow) - nothing more we can do.
        }
    }
}

module.exports = {
    getStartedPayload,
    buildConfigScreen,
    handleInteraction
};
