'use strict';

// Builds and posts the ticket panel from the settings saved on the dashboard.

const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    PermissionFlagsBits,
    ChannelType
} = require('discord.js');

const ticketConfig = require('../services/ticketConfig');
const { e, parse } = require('../safety/src/utils/emojis');

function parseColor(value, fallback = 0xD4AF37) {
    const clean = String(value || '').replace('#', '');
    return /^[0-9a-fA-F]{6}$/.test(clean) ? parseInt(clean, 16) : fallback;
}

function categoryOptions(types) {
    return types.map(type => {
        const option = { label: type.label.slice(0, 100), value: type.key };
        if (type.description) option.description = type.description.slice(0, 100);
        return option;
    });
}

const BUTTON_STYLE = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };

/** The public panel message: an embed plus a button or a category menu. */
function buildPanel(guild) {
    const settings = ticketConfig.getSettings(guild.id);
    const types = ticketConfig.listTypes(guild.id, { enabledOnly: true });
    const context = { server: guild.name };

    const embed = new EmbedBuilder()
        .setColor(parseColor(settings.panel_color))
        .setTitle(ticketConfig.fill(settings.panel_title, context).slice(0, 256))
        .setDescription(ticketConfig.fill(settings.panel_description, context).slice(0, 4096));
    if (settings.panel_image) embed.setImage(settings.panel_image);
    if (settings.panel_thumbnail) embed.setThumbnail(settings.panel_thumbnail);

    let row;
    if (settings.panel_style === 'menu' && types.length) {
        row = new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('oscar_ticket_category')
                .setPlaceholder(ticketConfig.fill(settings.panel_placeholder, context).slice(0, 150))
                .addOptions(categoryOptions(types))
        );
    } else {
        const button = new ButtonBuilder()
            .setCustomId('oscar_ticket_panel_open')
            .setLabel(ticketConfig.fill(settings.panel_button_label, context).slice(0, 80))
            .setStyle(BUTTON_STYLE[settings.panel_button_style] ?? ButtonStyle.Primary);
        const emoji = settings.panel_button_emoji ? parse(settings.panel_button_emoji) : parse(e('chat'));
        if (emoji) button.setEmoji(emoji);
        row = new ActionRowBuilder().addComponents(button);
    }

    return { embeds: [embed], components: [row], types };
}

/** The private "pick a category" message shown after the panel button is pressed. */
function buildCategoryPicker(guild) {
    const types = ticketConfig.listTypes(guild.id, { enabledOnly: true });
    if (!types.length) return null;
    const embed = new EmbedBuilder()
        .setColor(parseColor(ticketConfig.getSettings(guild.id).panel_color))
        .setTitle(`${guild.name} Support`)
        .setDescription(`Choose a support category below to open a ticket in ${guild.name}.`);
    const row = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('oscar_ticket_category')
            .setPlaceholder('Select a support category')
            .addOptions(categoryOptions(types))
    );
    return { embeds: [embed], components: [row] };
}

/**
 * Posts the panel in a channel, or updates the existing panel message when it is
 * still in that channel. Returns { ok, channelId, messageId } or { ok: false, error }.
 */
async function publish(client, guildId, channelId) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return { ok: false, error: 'Oscar is not in this server.' };

    const channel = guild.channels.cache.get(channelId);
    if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        return { ok: false, error: 'Pick a text channel for the panel.' };
    }
    const me = guild.members.me;
    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (!me || !channel.permissionsFor(me)?.has(needed)) {
        return { ok: false, error: `Oscar needs View Channel, Send Messages and Embed Links in #${channel.name}.` };
    }

    const panel = buildPanel(guild);
    if (!panel.types.length) return { ok: false, error: 'Turn on at least one ticket category before posting the panel.' };
    const payload = { embeds: panel.embeds, components: panel.components };

    const settings = ticketConfig.getSettings(guildId);
    let message = null;
    if (settings.panel_channel_id === channelId && settings.panel_message_id) {
        message = await channel.messages.fetch(settings.panel_message_id).catch(() => null);
        if (message) message = await message.edit(payload).catch(() => null);
    }
    if (!message) message = await channel.send(payload);

    ticketConfig.setPanelMessage(guildId, channel.id, message.id);
    return { ok: true, channelId: channel.id, messageId: message.id, updated: settings.panel_message_id === message.id };
}

module.exports = { buildPanel, buildCategoryPicker, publish, parseColor };
