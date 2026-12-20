'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ChannelType
} = require('discord.js');

const log = require('../utils/logger');
const ticketSystem = require('../utils/ticketSystem');
const panelStore = require('../utils/panelStore');
const serverNumbers = require('../services/serverNumbers');
const embeds = require('../utils/embeds');
const { e, parse } = require('../safety/src/utils/emojis');

// CATEGORIES
// Every ticket type the panel can create, plus the modal fields
// used to collect information up front. `answers` keys use the
// field `id` (snake_case) so utils/ticketSystem.js can render
// them nicely in the ticket embed and transcript.
//
// The top-level menu (SUPPORT_OPTIONS below) mirrors Oscar's
// support-request picker one-for-one: General Support, Bug Report,
// Player Report, Appeal, Media & Content Creator, Store & Purchases,
// Other Inquiries. "Partnership" is intentionally not offered here.

const CATEGORIES = {
    general_support: {
        label: 'General Support',
        breadcrumb: 'General Support',
        color: 0x5865F2,
        fields: [
            { id: 'subject', label: 'What do you need help with?', style: 'short', required: true },
            { id: 'details', label: 'Give us the full picture', style: 'paragraph', required: true }
        ]
    },
    bug_report: {
        label: 'Bug Report',
        breadcrumb: 'Bug Report',
        color: 0xEB459E,
        fields: [
            { id: 'summary', label: 'Short summary of the bug', style: 'short', required: true },
            { id: 'details', label: 'Steps to reproduce / more detail', style: 'paragraph', required: true }
        ]
    },
    player_report: {
        label: 'Player Report',
        breadcrumb: 'Player Report',
        color: 0xED4245,
        fields: [
            { id: 'reported_player', label: 'Player being reported (IGN or ID)', style: 'short', required: true },
            { id: 'details', label: 'What happened?', style: 'paragraph', required: true }
        ]
    },
    appeal_ingame_ban: {
        label: 'In-Game Ban Appeal',
        breadcrumb: 'Appeal → In-Game Appeal → Ban Appeal',
        color: 0xED4245,
        fields: [
            { id: 'ign', label: 'In-Game Name', style: 'short', required: true },
            { id: 'ban_id', label: 'Ban ID', style: 'short', required: true },
            { id: 'appeal_reason', label: 'Why should this ban be reviewed?', style: 'paragraph', required: true }
        ]
    },
    appeal_ingame_mute: {
        label: 'In-Game Mute Appeal',
        breadcrumb: 'Appeal → In-Game Appeal → Mute Appeal',
        color: 0xF59E0B,
        fields: [
            { id: 'ign', label: 'In-Game Name', style: 'short', required: true },
            { id: 'mute_id', label: 'Mute ID (if known)', style: 'short', required: false },
            { id: 'appeal_reason', label: 'Why should this mute be reviewed?', style: 'paragraph', required: true }
        ]
    },
    appeal_discord_ban: {
        label: 'Discord Ban Appeal',
        breadcrumb: 'Appeal → Discord Appeal → Ban Appeal',
        color: 0xED4245,
        fields: [
            { id: 'discord_id', label: 'Discord User ID', style: 'short', required: true },
            { id: 'appeal_reason', label: 'Why should this ban be reviewed?', style: 'paragraph', required: true }
        ]
    },
    appeal_discord_timeout: {
        label: 'Discord Timeout Appeal',
        breadcrumb: 'Appeal → Discord Appeal → Timeout Appeal',
        color: 0xF59E0B,
        fields: [
            { id: 'discord_id', label: 'Discord User ID', style: 'short', required: true },
            { id: 'appeal_reason', label: 'Why should this timeout be reviewed?', style: 'paragraph', required: true }
        ]
    },
    appeal_discord_warn: {
        label: 'Discord Warn Appeal',
        breadcrumb: 'Appeal → Discord Appeal → Warn Appeal',
        color: 0xF59E0B,
        fields: [
            { id: 'ign', label: 'In-Game Name', style: 'short', required: true },
            { id: 'discord_id', label: 'Discord User ID', style: 'short', required: true },
            { id: 'warn_count', label: 'Warn Count', style: 'short', required: true },
            { id: 'situation', label: 'Your side of the situation', style: 'paragraph', required: true }
        ]
    },
    media_content_creator: {
        label: 'Media & Content Creator',
        breadcrumb: 'Media & Content Creator',
        color: 0x57F287,
        fields: [
            { id: 'platform', label: 'Platform (YouTube, Twitch, TikTok, etc.)', style: 'short', required: true },
            { id: 'channel_link', label: 'Channel / profile link', style: 'short', required: true },
            { id: 'pitch', label: 'What are you looking to do with us?', style: 'paragraph', required: true }
        ]
    },
    store_purchases: {
        label: 'Store & Purchases',
        breadcrumb: 'Store & Purchases',
        color: 0x57F287,
        fields: [
            { id: 'order_id', label: 'Order / Transaction ID (if any)', style: 'short', required: false },
            { id: 'details', label: 'Describe the issue', style: 'paragraph', required: true }
        ]
    },
    other_inquiries: {
        label: 'Other Inquiries',
        breadcrumb: 'Other Inquiries',
        color: 0x99AAB5,
        fields: [
            { id: 'subject', label: 'Subject', style: 'short', required: true },
            { id: 'details', label: 'Tell us what you need', style: 'paragraph', required: true }
        ]
    }
};

// Top-level dropdown options - matches Oscar's support-request
// picker order and copy exactly (Appeal still branches into
// In-Game/Discord, then a punishment type, before reaching a modal).
const SUPPORT_OPTIONS = [
    { value: 'general_support', label: 'General Support', description: 'Questions, assistance, and general help.' },
    { value: 'bug_report', label: 'Bug Report', description: 'Report a bug or technical issue.' },
    { value: 'player_report', label: 'Player Report', description: 'Report a member for rule violations.' },
    { value: 'appeal', label: 'Appeal', description: 'Appeal a moderation action.' },
    { value: 'media_content_creator', label: 'Media & Content Creator', description: 'Creator applications and partnership inquiries.' },
    { value: 'store_purchases', label: 'Store & Purchases', description: 'Purchases, ranks, payments, and store issues.' },
    { value: 'other_inquiries', label: 'Other Inquiries', description: 'Anything that does not fit another category.' }
];

function getBreadcrumb(key) {
    return CATEGORIES[key]?.breadcrumb || CATEGORIES[key]?.label || null;
}

// UI builders

// The panel's look (title/description/color/button) is fully
// customizable per-server via /ticket-panel-edit - see utils/panelStore.js.
// These builders always read the latest saved config, with sensible
// defaults if a guild has never customized it.

function panelEmbed(guildId, guildName = null) {
    const cfg = panelStore.getPanelConfig(guildId, guildName);
    return new EmbedBuilder()
        .setColor(panelStore.parseColor(cfg.color))
        .setTitle(String(cfg.title || 'Support Panel').slice(0, 256))
        .setDescription(String(cfg.description || '').slice(0, 4096));
}

function panelRow(guildId, guildName = null) {
    const cfg = panelStore.getPanelConfig(guildId, guildName);
    const button = new ButtonBuilder()
        .setCustomId('oscar_ticket_panel_open')
        .setLabel(String(cfg.buttonLabel || 'Open a Ticket').slice(0, 80))
        .setStyle(ButtonStyle.Primary);
    const configuredEmoji = cfg.buttonEmoji;
    const isServerEmoji = typeof configuredEmoji === 'string' && /^<a?:[A-Za-z0-9_]+:\d+>$/.test(configuredEmoji.trim());
    const emojiValue = !configuredEmoji || isServerEmoji ? e('chat') : configuredEmoji;
    const buttonEmoji = typeof emojiValue === 'string' ? parse(emojiValue) : emojiValue;
    if (buttonEmoji) button.setEmoji(buttonEmoji);
    return new ActionRowBuilder().addComponents(button);
}

function categorySelectEmbed(guildName = 'this server') {
    return embeds.base().setTitle(`${guildName} Support`)
        .setDescription(`Choose a support category below to open a ticket in ${guildName}.`);
}

function categorySelectRow() {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('oscar_ticket_category')
        .setPlaceholder('Select a support category')
        .addOptions(SUPPORT_OPTIONS);
    return new ActionRowBuilder().addComponents(menu);
}

function appealTypeEmbed() {
    return embeds.base()
        .setTitle('Appeal type')
        .setDescription('Is this about an in-game punishment or something that happened here on Discord?');
}

function appealTypeRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_ticket_panel_appeal_ingame').setLabel('In-Game Appeal').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_ticket_panel_appeal_discord').setLabel('Discord Appeal').setStyle(ButtonStyle.Secondary)
    );
}

function ingameAppealEmbed() {
    return embeds.base()
        .setTitle('In-Game Appeal')
        .setDescription('What kind of punishment are you appealing?');
}

function ingameAppealRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_ticket_panel_modal_appeal_ingame_ban').setLabel('Ban Appeal').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_ticket_panel_modal_appeal_ingame_mute').setLabel('Mute Appeal').setStyle(ButtonStyle.Secondary)
    );
}

function discordAppealEmbed() {
    return embeds.base()
        .setTitle('Discord Appeal')
        .setDescription('What are you appealing?');
}

function discordAppealRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('oscar_ticket_panel_modal_appeal_discord_ban').setLabel('Ban Appeal').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_ticket_panel_modal_appeal_discord_timeout').setLabel('Timeout Appeal').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('oscar_ticket_panel_modal_appeal_discord_warn').setLabel('Warn Appeal').setStyle(ButtonStyle.Secondary)
    );
}

function buildCategoryModal(key) {
    const category = CATEGORIES[key];
    if (!category) return null;

    const modal = new ModalBuilder()
        .setCustomId(`oscar_ticket_modal:${key}`)
        .setTitle(category.label.slice(0, 45));

    const rows = category.fields.slice(0, 5).map(field =>
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId(field.id)
                .setLabel(field.label.slice(0, 45))
                .setStyle(field.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
                .setRequired(field.required !== false)
                .setMaxLength(field.style === 'paragraph' ? 1000 : 200)
        )
    );

    modal.addComponents(...rows);
    return modal;
}

// Ticket creation (shared by handleselect + handlemodal paths)

async function openTicketLimitReached(interaction) {
    const open = ticketSystem.countOpenTicketsByUser(interaction.guild.id, interaction.user.id);
    if (open >= ticketSystem.MAX_OPEN_TICKETS) {
        await interaction.reply({
            content: `You already have ${ticketSystem.MAX_OPEN_TICKETS} open ticket(s). Please close one before opening another.`,
            flags: MessageFlags.Ephemeral
        });
        return true;
    }
    return false;
}

// Slash command - /ticket-panel

module.exports = {
    CATEGORIES,
    SUPPORT_OPTIONS,
    getBreadcrumb,

    data: new SlashCommandBuilder()
        .setName('ticket-panel')
        .setDescription('Post this server’s support panel in a channel.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addChannelOption(option =>
            option
                .setName('channel')
                .setDescription('Channel to post the panel in (defaults to this channel).')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false)
        ),

    async execute(interaction) {
        const channel = interaction.options.getChannel('channel') || interaction.channel;

        const message = await channel.send({
            embeds: [panelEmbed(interaction.guild.id, interaction.guild.name)],
            components: [panelRow(interaction.guild.id, interaction.guild.name)]
        });

        panelStore.setPanelMessage(interaction.guild.id, channel.id, message.id);

        await interaction.reply({
            content: `Support panel posted in ${channel}. This is server **S${serverNumbers.get(interaction.guild.id)}**, so its tickets end in \`S${serverNumbers.get(interaction.guild.id)}\`. Use \`/ticket-panel-edit\` any time to customize it.`,
            flags: MessageFlags.Ephemeral
        });
    },

    // Exposed so ticket-panel-edit.js / ticket-panel-reset.js can rebuild
    // and re-render the live panel message after a config change.
    panelEmbed,
    panelRow,

    // Buttons routed through oscar_ticket_panel_*
    async handlePanelButton(interaction) {
        const { customId } = interaction;

        if (customId === 'oscar_ticket_panel_open') {
            return interaction.reply({
                embeds: [categorySelectEmbed(interaction.guild?.name || 'this server')],
                components: [categorySelectRow()],
                flags: MessageFlags.Ephemeral
            });
        }

        if (customId === 'oscar_ticket_panel_appeal_ingame') {
            return interaction.update({ embeds: [ingameAppealEmbed()], components: [ingameAppealRow()] });
        }

        if (customId === 'oscar_ticket_panel_appeal_discord') {
            return interaction.update({ embeds: [discordAppealEmbed()], components: [discordAppealRow()] });
        }

        if (customId.startsWith('oscar_ticket_panel_modal_')) {
            const key = customId.replace('oscar_ticket_panel_modal_', '');
            const modal = buildCategoryModal(key);
            if (!modal) {
                return interaction.reply({ content: 'Unknown ticket category.', flags: MessageFlags.Ephemeral });
            }
            return interaction.showModal(modal);
        }

        log.warn(`Unhandled ticket panel button: ${customId}`);
    },

    // Category select menu (oscar_ticket_category)
    async handleSelect(interaction) {
        const value = interaction.values[0];

        if (value === 'appeal') {
            return interaction.update({ embeds: [appealTypeEmbed()], components: [appealTypeRow()] });
        }

        const modal = buildCategoryModal(value);
        if (!modal) {
            return interaction.reply({ content: 'Unknown ticket category.', flags: MessageFlags.Ephemeral });
        }
        return interaction.showModal(modal);
    },

    // Modal submit (oscar_ticket_modal:<categorykey>)
    async handleModal(interaction) {
        const key = interaction.customId.split(':')[1];
        const category = CATEGORIES[key];

        if (!category) {
            return interaction.reply({ content: 'Unknown ticket category.', flags: MessageFlags.Ephemeral });
        }

        if (await openTicketLimitReached(interaction)) return;

        const existing = ticketSystem.getOpenTicketByUser(interaction.guild.id, interaction.user.id);
        if (existing) {
            return interaction.reply({
                content: `You already have an open ticket: <#${existing.channelId}>`,
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const answers = {};
        for (const field of category.fields) {
            const value = interaction.fields.getTextInputValue(field.id);
            if (value) answers[field.id] = value;
        }

        try {
            const ticket = await ticketSystem.createTicket({
                guild: interaction.guild,
                user: interaction.user,
                categoryKey: key,
                category,
                answers
            });

            await interaction.editReply({ content: `Ticket created: <#${ticket.channelId}>` });
        } catch (error) {
            log.error('Failed to create ticket', error);
            await interaction.editReply({ content: 'Unable to create your ticket. Please try again.' });
        }
    }
};
