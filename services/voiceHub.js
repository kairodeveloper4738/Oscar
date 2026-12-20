'use strict';

const {
    ChannelType,
    PermissionFlagsBits,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    UserSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    MessageFlags
} = require('discord.js');

const voiceDb = require('./voiceDb');
const log = require('../utils/logger');

const COLOR = 0x2B2D42;
const COLOR_LOCKED = 0xEF4444;
const COLOR_OPEN = 0x22C55E;

// Helpers

function renderName(template, member) {
    const base = template && template.trim().length ? template : '{user}\'s channel';

    return base
        .replace(/\{user\}/gi, member.displayName || member.user.username)
        .replace(/\{username\}/gi, member.user.username)
        .slice(0, 100);
}

function isManager(interaction, record) {
    if (!record) return false;

    if (interaction.user.id === record.owner_id) return true;

    if (interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)) return true;

    const settings = voiceDb.getSettings(interaction.guildId);

    if (settings.moderator_role_id && interaction.member.roles.cache.has(settings.moderator_role_id)) {
        return true;
    }

    return false;
}

function findRecordForInteraction(interaction) {
    // Panel commands are used from inside the temp channel itself,
    // or from a control message posted in the channel.
    const channel = interaction.channel;

    if (channel && voiceDb.getChannel(channel.id)) {
        return voiceDb.getChannel(channel.id);
    }

    const voiceState = interaction.member?.voice;

    if (voiceState?.channelId) {
        const record = voiceDb.getChannel(voiceState.channelId);
        if (record) return record;
    }

    return null;
}

// Panel embed

function buildPanel(record, guild) {
    const channel = guild.channels.cache.get(record.channel_id);
    const owner = guild.members.cache.get(record.owner_id);
    const blocked = voiceDb.blockedUsers(record.channel_id);

    const embed = new EmbedBuilder()
        .setColor(record.locked ? COLOR_LOCKED : COLOR_OPEN)
        .setTitle('Voice Channel Control Panel')
        .setDescription(
            `Manage **${channel ? channel.name : 'this channel'}** below. Only the channel owner and configured moderators can use these controls.`
        )
        .addFields(
            { name: 'Owner', value: owner ? `${owner}` : 'Unknown', inline: true },
            { name: 'Status', value: record.locked ? 'Locked' : 'Open', inline: true },
            { name: 'Members', value: `${channel ? channel.members.size : 0}${channel && channel.userLimit ? ` / ${channel.userLimit}` : ''}`, inline: true },
            { name: 'Blocked users', value: blocked.length ? `${blocked.length}` : 'None', inline: true }
        );

    const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_voice_btn:edit').setLabel('Edit Channel').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_voice_btn:lock').setLabel(record.locked ? 'Unlock Channel' : 'Lock Channel').setStyle(record.locked ? ButtonStyle.Success : ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('oscar_voice_btn:hide').setLabel('Toggle Visibility').setStyle(ButtonStyle.Secondary)
    );

    const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_voice_btn:invite').setLabel('Invite User').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('oscar_voice_btn:kick').setLabel('Kick User').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_voice_btn:block').setLabel('Block User').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('oscar_voice_btn:unblock').setLabel('Unblock User').setStyle(ButtonStyle.Secondary)
    );

    const row3 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_voice_btn:claim').setLabel('Claim Ownership').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_voice_btn:transfer').setLabel('Transfer Ownership').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('oscar_voice_btn:close').setLabel('Close Channel').setStyle(ButtonStyle.Danger)
    );

    return { embeds: [embed], components: [row1, row2, row3] };
}

async function refreshPanel(guild, record) {
    if (!record.panel_message_id) return;

    const channel = guild.channels.cache.get(record.channel_id);
    if (!channel) return;

    try {
        const message = await channel.messages.fetch(record.panel_message_id);
        const payload = buildPanel(record, guild);
        await message.edit(payload);
    } catch {
        // panel message gone - ignore
    }
}

// Channel creation

async function createTempChannel(member, hubChannel) {
    const guild = member.guild;
    const settings = voiceDb.getSettings(guild.id);

    const parentId = settings.category_id || hubChannel.parentId || null;
    const name = renderName(settings.name_template, member);

    const overwrites = [
        {
            id: guild.roles.everyone.id,
            allow: settings.default_locked ? [] : [PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel],
            deny: settings.default_locked ? [PermissionFlagsBits.Connect] : []
        },
        {
            id: member.id,
            allow: [
                PermissionFlagsBits.Connect,
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.Speak,
                PermissionFlagsBits.ManageChannels,
                PermissionFlagsBits.MoveMembers
            ]
        },
        {
            id: guild.members.me.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers]
        }
    ];

    if (settings.moderator_role_id && guild.roles.cache.has(settings.moderator_role_id)) {
        overwrites.push({
            id: settings.moderator_role_id,
            allow: [PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel, PermissionFlagsBits.MoveMembers]
        });
    }

    const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildVoice,
        parent: parentId || undefined,
        userLimit: settings.default_limit || 0,
        permissionOverwrites: overwrites,
        reason: `Dynamic voice channel created by ${member.user.tag}`
    });

    const record = voiceDb.createChannel(guild.id, channel.id, member.id, hubChannel.id);

    try {
        await member.voice.setChannel(channel).catch(() => {});
    } catch {}

    try {
        const payload = buildPanel(record, guild);
        const panelMessage = await channel.send(payload);
        voiceDb.setPanelMessage(channel.id, panelMessage.id);
    } catch (error) {
        log.error('Failed to post voice control panel', error);
    }

    return channel;
}

// Per-channel pending cleanup timers, used by scheduleCleanup() below
// to debounce deletion so a rapid leave -> rejoin doesn't race with
// the channel getting deleted out from under the rejoining member.
const pendingCleanups = new Map();
const CLEANUP_DEBOUNCE_MS = 5000;

async function cleanupChannel(guild, channelId) {
    const pending = pendingCleanups.get(channelId);

    if (pending) {
        clearTimeout(pending);
        pendingCleanups.delete(channelId);
    }

    const record = voiceDb.getChannel(channelId);
    if (!record) return;

    voiceDb.deleteChannel(channelId);

    const channel = guild.channels.cache.get(channelId);

    if (channel) {
        try {
            await channel.delete('Dynamic voice channel emptied');
        } catch (error) {
            if (error?.code !== 10003) {
                log.error('Failed to delete empty voice channel', error);
            }
        }
    }
}

// Debounced version of cleanupChannel(): waits briefly, then
// re-verifies the channel is still tracked and still empty before
// actually deleting anything. This is what handleVoiceStateUpdate
// calls when a channel empties out, so a quick leave/rejoin (e.g. a
// voice region hiccup) never gets caught mid-delete.
function scheduleCleanup(guild, channelId) {
    if (pendingCleanups.has(channelId)) {
        // Already scheduled - never stack multiple timers for the
        // same channel on repeated leave events.
        return;
    }

    const timer = setTimeout(async () => {
        pendingCleanups.delete(channelId);

        try {
            const record = voiceDb.getChannel(channelId);
            if (!record) return; // already closed/cleaned up in the meantime

            const channel = guild.channels.cache.get(channelId);

            if (!channel) {
                // Tracked in the DB but gone from Discord (e.g. deleted
                // manually while empty) - clear the stale record.
                await cleanupChannel(guild, channelId);
                return;
            }

            if (channel.members.size === 0) {
                await cleanupChannel(guild, channelId);
            }
        } catch (error) {
            log.error('Debounced voice channel cleanup failed', error);
        }
    }, CLEANUP_DEBOUNCE_MS);

    // Never let this timer keep the process alive on its own.
    if (typeof timer.unref === 'function') timer.unref();

    pendingCleanups.set(channelId, timer);
}

// Startup reconciliation

/**
 * Sweeps a guild's tracked dynamic voice channels on bot startup/rejoin.
 * Any temp channel that is empty (or was deleted while the bot was
 * offline) is cleaned up, so channels never get "stuck" after a restart.
 */
async function reconcileGuild(guild) {
    let cleaned = 0;

    for (const record of voiceDb.allChannels(guild.id)) {
        const channel = guild.channels.cache.get(record.channel_id);

        if (!channel || channel.members.size === 0) {
            await cleanupChannel(guild, record.channel_id);
            cleaned++;
        }
    }

    if (cleaned) {
        log.info(`Voice hub reconciliation: removed ${cleaned} stale channel(s) in ${guild.name} (${guild.id})`);
    }

    return cleaned;
}

// Voice state handling

async function handleVoiceStateUpdate(oldState, newState) {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    // Joined a hub / "join to create" channel.
    if (newState.channelId && newState.channelId !== oldState.channelId) {
        if (voiceDb.isHubChannel(guild.id, newState.channelId)) {
            try {
                const hubChannel = guild.channels.cache.get(newState.channelId);
                if (hubChannel && newState.member) {
                    await createTempChannel(newState.member, hubChannel);
                }
            } catch (error) {
                log.error('Failed to create dynamic voice channel', error);
            }
        }
    }

    // Left a channel - check if it is now an empty temp channel.
    if (oldState.channelId && oldState.channelId !== newState.channelId) {
        const record = voiceDb.getChannel(oldState.channelId);

        if (record) {
            const channel = guild.channels.cache.get(oldState.channelId);

            if (channel && channel.members.size === 0) {
                scheduleCleanup(guild, oldState.channelId);
            } else if (channel && record.owner_id === oldState.member?.id) {
                // Owner left but others remain - leave ownership as-is,
                // "Claim ownership" becomes available in the panel.
                await refreshPanel(guild, record);
            }
        }
    }
}

// Permission mutations

async function applyLock(channel, locked) {
    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
        Connect: locked ? false : null
    });

    voiceDb.setLocked(channel.id, locked);
}

async function applyVisibility(channel, hidden) {
    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
        ViewChannel: hidden ? false : null
    });
}

// Interaction entrypoint

async function reply(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };

    if (interaction.replied || interaction.deferred) {
        return interaction.followUp(payload);
    }

    return interaction.reply(payload);
}

async function handleInteraction(interaction) {
    if (interaction.isButton()) {
        return handleButton(interaction);
    }

    if (interaction.isUserSelectMenu()) {
        return handleUserSelect(interaction);
    }

    if (interaction.isModalSubmit()) {
        return handleModal(interaction);
    }
}

async function handleButton(interaction) {
    const [, action] = interaction.customId.split(':');
    const record = findRecordForInteraction(interaction);

    if (!record) {
        return reply(interaction, 'This is not a dynamic voice channel, or it no longer exists.');
    }

    const channel = interaction.guild.channels.cache.get(record.channel_id);

    if (!channel) {
        return reply(interaction, 'This voice channel no longer exists.');
    }

    if (action !== 'claim' && !isManager(interaction, record)) {
        return reply(interaction, 'Only the channel owner or a configured moderator can do that.');
    }

    switch (action) {

        case 'edit': {
            const modal = new ModalBuilder()
                .setCustomId(`oscar_voice_modal:edit:${channel.id}`)
                .setTitle('Edit Voice Channel');

            const nameInput = new TextInputBuilder()
                .setCustomId('name')
                .setLabel('Channel name')
                .setStyle(TextInputStyle.Short)
                .setValue(channel.name)
                .setMaxLength(100)
                .setRequired(true);

            const limitInput = new TextInputBuilder()
                .setCustomId('limit')
                .setLabel('User limit (0 = unlimited, max 99)')
                .setStyle(TextInputStyle.Short)
                .setValue(String(channel.userLimit || 0))
                .setMaxLength(2)
                .setRequired(false);

            modal.addComponents(
                new ActionRowBuilder().addComponents(nameInput),
                new ActionRowBuilder().addComponents(limitInput)
            );

            return interaction.showModal(modal);
        }

        case 'lock': {
            const nextState = !record.locked;
            await applyLock(channel, nextState);
            await refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
            return reply(interaction, nextState ? 'Channel locked. Only invited members can join.' : 'Channel unlocked.');
        }

        case 'hide': {
            const overwrite = channel.permissionOverwrites.cache.get(interaction.guild.roles.everyone.id);
            const currentlyHidden = overwrite?.deny?.has(PermissionFlagsBits.ViewChannel);
            await applyVisibility(channel, !currentlyHidden);
            return reply(interaction, !currentlyHidden ? 'Channel hidden from the server.' : 'Channel visible again.');
        }

        case 'close': {
            await reply(interaction, 'Closing this channel...');
            await cleanupChannel(interaction.guild, channel.id);
            return;
        }

        case 'invite': {
            const select = new UserSelectMenuBuilder()
                .setCustomId(`oscar_voice_sel:invite:${channel.id}`)
                .setPlaceholder('Select a user to invite')
                .setMinValues(1)
                .setMaxValues(5);

            return interaction.reply({
                content: 'Select up to 5 users to invite:',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: MessageFlags.Ephemeral
            });
        }

        case 'kick': {
            const select = new UserSelectMenuBuilder()
                .setCustomId(`oscar_voice_sel:kick:${channel.id}`)
                .setPlaceholder('Select a user to kick')
                .setMinValues(1)
                .setMaxValues(5);

            return interaction.reply({
                content: 'Select up to 5 users to remove from the channel:',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: MessageFlags.Ephemeral
            });
        }

        case 'block': {
            const select = new UserSelectMenuBuilder()
                .setCustomId(`oscar_voice_sel:block:${channel.id}`)
                .setPlaceholder('Select a user to block')
                .setMinValues(1)
                .setMaxValues(5);

            return interaction.reply({
                content: 'Select up to 5 users to block from this channel:',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: MessageFlags.Ephemeral
            });
        }

        case 'unblock': {
            const select = new UserSelectMenuBuilder()
                .setCustomId(`oscar_voice_sel:unblock:${channel.id}`)
                .setPlaceholder('Select a user to unblock')
                .setMinValues(1)
                .setMaxValues(5);

            return interaction.reply({
                content: 'Select up to 5 users to unblock:',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: MessageFlags.Ephemeral
            });
        }

        case 'claim': {
            const ownerPresent = channel.members.has(record.owner_id);

            if (ownerPresent) {
                return reply(interaction, 'The current owner is still in the channel, so ownership cannot be claimed.');
            }

            if (!channel.members.has(interaction.user.id)) {
                return reply(interaction, 'You must be in the channel to claim ownership.');
            }

            voiceDb.setOwner(channel.id, interaction.user.id);
            await refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
            return reply(interaction, 'You are now the owner of this channel.');
        }

        case 'transfer': {
            const select = new UserSelectMenuBuilder()
                .setCustomId(`oscar_voice_sel:transfer:${channel.id}`)
                .setPlaceholder('Select the new owner')
                .setMinValues(1)
                .setMaxValues(1);

            return interaction.reply({
                content: 'Select a member of this channel to transfer ownership to:',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: MessageFlags.Ephemeral
            });
        }

        default:
            return reply(interaction, 'Unknown action.');
    }
}

async function handleUserSelect(interaction) {
    const [, action, channelId] = interaction.customId.split(':');
    const record = voiceDb.getChannel(channelId);

    if (!record) {
        return reply(interaction, 'This voice channel no longer exists.');
    }

    const channel = interaction.guild.channels.cache.get(channelId);

    if (!channel) {
        return reply(interaction, 'This voice channel no longer exists.');
    }

    if (!isManager(interaction, record)) {
        return reply(interaction, 'Only the channel owner or a configured moderator can do that.');
    }

    const users = interaction.users;

    switch (action) {

        case 'invite': {
            for (const user of users.values()) {
                await channel.permissionOverwrites.edit(user.id, {
                    ViewChannel: true,
                    Connect: true
                }).catch(() => {});
            }

            return reply(interaction, `Invited ${users.size} user(s) to the channel.`);
        }

        case 'kick': {
            let count = 0;

            for (const user of users.values()) {
                const member = interaction.guild.members.cache.get(user.id);

                if (member?.voice?.channelId === channel.id) {
                    await member.voice.setChannel(null).catch(() => {});
                    count++;
                }
            }

            return reply(interaction, count ? `Removed ${count} user(s) from the channel.` : 'None of the selected users were in the channel.');
        }

        case 'block': {
            for (const user of users.values()) {
                voiceDb.blockUser(channel.id, user.id);

                await channel.permissionOverwrites.edit(user.id, {
                    ViewChannel: false,
                    Connect: false
                }).catch(() => {});

                const member = interaction.guild.members.cache.get(user.id);

                if (member?.voice?.channelId === channel.id) {
                    await member.voice.setChannel(null).catch(() => {});
                }
            }

            await refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
            return reply(interaction, `Blocked ${users.size} user(s) from this channel.`);
        }

        case 'unblock': {
            for (const user of users.values()) {
                voiceDb.unblockUser(channel.id, user.id);

                await channel.permissionOverwrites.delete(user.id).catch(() => {});
            }

            await refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
            return reply(interaction, `Unblocked ${users.size} user(s).`);
        }

        case 'transfer': {
            const target = users.first();

            if (!target) {
                return reply(interaction, 'No user selected.');
            }

            const member = interaction.guild.members.cache.get(target.id);

            if (!member || member.voice.channelId !== channel.id) {
                return reply(interaction, 'The selected user must be in the channel to receive ownership.');
            }

            voiceDb.setOwner(channel.id, target.id);

            await channel.permissionOverwrites.edit(target.id, {
                ViewChannel: true,
                Connect: true,
                ManageChannels: true,
                MoveMembers: true
            }).catch(() => {});

            await refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
            return reply(interaction, `Ownership transferred to ${target}.`);
        }
    }
}

async function handleModal(interaction) {
    const [, action, channelId] = interaction.customId.split(':');

    if (action !== 'edit') return;

    const channel = interaction.guild.channels.cache.get(channelId);

    if (!channel) {
        return reply(interaction, 'This voice channel no longer exists.');
    }

    const name = interaction.fields.getTextInputValue('name')?.trim().slice(0, 100);
    const rawLimit = interaction.fields.getTextInputValue('limit')?.trim();

    const updates = {};

    if (name) updates.name = name;

    if (rawLimit !== undefined && rawLimit !== '') {
        const limit = Math.max(0, Math.min(99, Number(rawLimit) || 0));
        updates.userLimit = limit;
    }

    try {
        await channel.edit(updates);
    } catch (error) {
        log.error('Failed to edit dynamic voice channel', error);
        return reply(interaction, 'Failed to update the channel. Check my permissions and try again.');
    }

    const record = voiceDb.getChannel(channel.id);
    if (record) await refreshPanel(interaction.guild, record);

    return reply(interaction, 'Channel updated.');
}

module.exports = {
    handleVoiceStateUpdate,
    handleInteraction,
    createTempChannel,
    cleanupChannel,
    reconcileGuild,
    buildPanel,
    refreshPanel,
    isManager,
    findRecordForInteraction,
    applyLock,
    applyVisibility
};
