'use strict';

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    RoleSelectMenuBuilder,
    UserSelectMenuBuilder,
    ChannelSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ChannelType,
    MessageFlags,
    PermissionFlagsBits
} = require('discord.js');

const giveaways = require('./giveaways');
const gm = require('./giveawayMessage');
const embeds = require('../utils/embeds');
const logger = require('../utils/logger');
const { parseDuration, formatDuration } = require('../utils/time');

// OSCAR GIVEAWAY BUILDER
//
// A short-lived, in-memory, per-user editing session - the same
// architectural shape as the other editor-style panels
// (session Map + a single message component collector driving
// modals/selects/buttons on one message), adapted for giveaways
// rather than duplicated wholesale. It never touches the database
// until "Confirm & Send Now" - everything before that lives only in
// `session.draft`, which is exactly the config shape
// services/giveawayMessage.js renders, so the live preview and the
// final created giveaway can never disagree (see buildRenderConfig).

const sessions = new Map();
const SESSION_IDLE_MS = 10 * 60 * 1000; // 10 minutes of inactivity
const MODAL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ROLE_SELECT = 10;

const SECTIONS = [
    { value: 'basic', label: 'Basic', description: 'Prize, winners, duration, channel, host' },
    { value: 'design', label: 'Message & Embed', description: 'Raw content, embed text, mentions' },
    { value: 'images', label: 'Images & Color', description: 'Thumbnail, image, icons, embed color' },
    { value: 'button', label: 'Entry Button', description: 'Label, emoji, style' },
    { value: 'requirements', label: 'Requirements', description: 'Required/blocked roles, age, level' },
    { value: 'bonus', label: 'Bonus Entries', description: 'Booster/role weighted bonuses' },
    { value: 'results', label: 'Results & DM', description: 'Result message, winner DMs, claim window' },
    { value: 'advanced', label: 'Advanced', description: 'Templates, scheduling, entry count, edit-on-end' }
];

function makeSessionId() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function findOpenSession(userId, guildId) {
    for (const session of sessions.values()) {
        if (session.userId === userId && session.guildId === guildId) return session;
    }
    return null;
}

// Draft ↔ render / persist adapters

function defaultDraft({ prize, winnerCount, durationMs, channelId, hostId, prefill = {} }) {
    return {
        prize: prize || null,
        description: prefill.description || null,
        sponsor: prefill.sponsor || null,
        winnerCount: winnerCount || 1,
        durationMs: durationMs || null,
        channelId: prefill.channelId || channelId || null,
        hostId: prefill.hostId || hostId || null,
        mode: 'embed',
        content: null,
        embed: {
            color: gm.normalizeHexColor(prefill.color) ?? gm.COLOR_PRESETS.default,
            url: null,
            author: null,
            thumbnail: null,
            image: prefill.imageUrl || null,
            showDefaultFields: true,
            fields: []
        },
        button: { label: 'Enter Giveaway', emoji: '🎉', style: 'Primary' },
        allowedMentions: { everyone: false, roles: false, users: true },
        requirements: {
            requiredRoleIds: prefill.requiredRoleIds || [],
            requiredMode: 'ALL',
            blockedRoleIds: prefill.blockedRoleIds || [],
            minAccountAgeDays: prefill.minAccountAgeDays || 0,
            minJoinAgeDays: prefill.minJoinAgeDays || 0,
            minLevel: prefill.minLevel || 0,
            boosterRequired: prefill.boosterRequired || false
        },
        bonusRules: prefill.bonusRules || [],
        result: { content: null, color: null, claimDurationMs: null },
        dm: { enabled: false, message: null },
        advanced: { showEntryCount: true, editOnEnd: true, template: 'default' },
        scheduleDelayMs: 0
    };
}

/**
 * Turns a draft into the exact config shape services/giveawayMessage.js
 * expects - the SAME function used for the live preview and (via
 * draftToCreateOpts below) for what's actually persisted, so the two
 * can never structurally diverge.
 */
function buildRenderConfig(session, { guildName, status = 'draft', entryCount = 0 } = {}) {
    const d = session.draft;
    return {
        id: session.giveawayId || null,
        guildId: session.guildId,
        channelId: d.channelId,
        hostId: d.hostId || session.userId,
        sponsor: d.sponsor,
        prize: d.prize || 'Untitled Prize',
        winnerCount: d.winnerCount,
        endsAt: d.durationMs ? Date.now() + (d.scheduleDelayMs || 0) + d.durationMs : null,
        status,
        entryCount,
        guildName,
        mode: d.mode,
        content: d.content,
        embed: { ...d.embed, description: d.description },
        button: d.button,
        allowedMentions: d.allowedMentions,
        requirements: d.requirements,
        bonusRules: d.bonusRules,
        result: d.result,
        dm: d.dm,
        advanced: d.advanced
    };
}

function draftToCreateOpts(session) {
    const d = session.draft;
    const now = Date.now();
    const scheduledPostAt = d.scheduleDelayMs > 0 ? now + d.scheduleDelayMs : null;
    const endsAt = (scheduledPostAt || now) + d.durationMs;

    return {
        guildId: session.guildId,
        channelId: d.channelId,
        hostId: d.hostId || session.userId,
        prize: d.prize,
        description: d.description,
        sponsor: d.sponsor,
        winnerCount: d.winnerCount,
        endsAt,
        scheduledPostAt,
        requiredRoleIds: d.requirements.requiredRoleIds,
        requirementMode: d.requirements.requiredMode,
        blockedRoleIds: d.requirements.blockedRoleIds,
        minAccountAgeDays: d.requirements.minAccountAgeDays,
        minJoinAgeDays: d.requirements.minJoinAgeDays,
        minLevel: d.requirements.minLevel,
        boosterRequired: d.requirements.boosterRequired,
        bonusRules: d.bonusRules,
        mode: d.mode,
        content: d.content,
        embed: d.embed,
        button: d.button,
        allowedMentions: d.allowedMentions,
        result: {
            ...d.result,
            claimDeadlineMs: d.result.claimDurationMs ? endsAt + d.result.claimDurationMs : null
        },
        dm: d.dm,
        template: d.advanced.template,
        advanced: d.advanced
    };
}

// Summary / panel

function countConfiguredRequirements(r) {
    let n = r.requiredRoleIds.length ? 1 : 0;
    n += r.blockedRoleIds.length ? 1 : 0;
    n += r.minAccountAgeDays > 0 ? 1 : 0;
    n += r.minJoinAgeDays > 0 ? 1 : 0;
    n += r.minLevel > 0 ? 1 : 0;
    n += r.boosterRequired ? 1 : 0;
    return n;
}

function countConfiguredImages(embed) {
    return ['thumbnail', 'image'].filter(k => embed[k]).length +
        (embed.author?.iconURL ? 1 : 0);
}

function modeLabel(mode) {
    return { embed: 'Embed only', raw: 'Raw message only', both: 'Raw + Embed' }[mode] || 'Embed only';
}

function buildSummaryEmbed(session) {
    const d = session.draft;
    const config = buildRenderConfig(session);
    const validation = gm.validateConfig(config);

    const fields = [
        { name: 'Prize', value: d.prize || '*Not set*', inline: true },
        { name: 'Winners', value: String(d.winnerCount), inline: true },
        { name: 'Duration', value: d.durationMs ? formatDuration(d.durationMs) : '*Not set*', inline: true },
        { name: 'Channel', value: d.channelId ? `<#${d.channelId}>` : '*Not set*', inline: true },
        { name: 'Host', value: `<@${d.hostId || session.userId}>`, inline: true },
        { name: 'Design', value: modeLabel(d.mode), inline: true },
        { name: 'Requirements', value: `${countConfiguredRequirements(d.requirements)} configured`, inline: true },
        { name: 'Bonus Entries', value: `${d.bonusRules.length} rule(s)`, inline: true },
        { name: 'Images', value: `${countConfiguredImages(d.embed)} configured`, inline: true },
        { name: 'Winner DM', value: d.dm.enabled ? 'Enabled' : 'Disabled', inline: true },
        { name: 'Start', value: d.scheduleDelayMs > 0 ? `In ${formatDuration(d.scheduleDelayMs)}` : 'Immediately', inline: true },
        { name: 'Status', value: validation.valid ? 'Ready' : `${validation.errors.length} issue(s)`, inline: true }
    ];

    return embeds.card({
        title: 'Giveaway Builder',
        description: `Section: **${SECTIONS.find(s => s.value === session.section)?.label}**\nUse the menu below to jump between sections. Nothing is posted until you click **Confirm & Send**.`,
        fields,
    });
}

function navRow(session) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(id(session, 'preview')).setLabel('Preview').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(id(session, 'confirm')).setLabel('Confirm & Send').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(id(session, 'cancel')).setLabel('Cancel').setStyle(ButtonStyle.Danger)
    );
}

function sectionSelectRow(session) {
    const select = new StringSelectMenuBuilder()
        .setCustomId(id(session, 'section'))
        .setPlaceholder('Jump to a section...')
        .addOptions(SECTIONS.map(s => ({
            label: s.label,
            value: s.value,
            description: s.description,
            default: s.value === session.section
        })));

    return new ActionRowBuilder().addComponents(select);
}

function id(session, action) {
    return `oscar_gwb:${action}:${session.id}`;
}

function toggleButton(session, action, label, active) {
    return new ButtonBuilder()
        .setCustomId(id(session, action))
        .setLabel(`${label}: ${active ? 'On' : 'Off'}`)
        .setStyle(active ? ButtonStyle.Success : ButtonStyle.Secondary);
}

function buildSectionRows(session) {
    const d = session.draft;

    switch (session.section) {
        case 'basic': {
            const channelSelect = new ChannelSelectMenuBuilder()
                .setCustomId(id(session, 'set_channel'))
                .setPlaceholder('Choose the target channel')
                .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

            const hostSelect = new UserSelectMenuBuilder()
                .setCustomId(id(session, 'set_host'))
                .setPlaceholder('Choose a host (defaults to you)');

            return [
                new ActionRowBuilder().addComponents(channelSelect),
                new ActionRowBuilder().addComponents(hostSelect),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_basic')).setLabel('Edit Prize / Description / Winners / Duration').setStyle(ButtonStyle.Primary)
                )
            ];
        }

        case 'design': {
            const modeSelect = new StringSelectMenuBuilder()
                .setCustomId(id(session, 'set_mode'))
                .setPlaceholder('Message mode')
                .addOptions([
                    { label: 'Embed only', value: 'embed', default: d.mode === 'embed' },
                    { label: 'Raw message only', value: 'raw', default: d.mode === 'raw' },
                    { label: 'Raw message + Embed', value: 'both', default: d.mode === 'both' }
                ]);

            return [
                new ActionRowBuilder().addComponents(modeSelect),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_content')).setLabel('Edit Raw Content').setStyle(ButtonStyle.Primary).setDisabled(d.mode === 'embed'),
                    new ButtonBuilder().setCustomId(id(session, 'edit_embed_extra')).setLabel('Edit Author / URL').setStyle(ButtonStyle.Primary).setDisabled(d.mode === 'raw')
                ),
                new ActionRowBuilder().addComponents(
                    toggleButton(session, 'toggle_mention_everyone', '@everyone/@here', d.allowedMentions.everyone),
                    toggleButton(session, 'toggle_mention_roles', 'Role mentions', d.allowedMentions.roles),
                    toggleButton(session, 'toggle_mention_users', 'User mentions', d.allowedMentions.users)
                )
            ];
        }

        case 'images': {
            const colorSelect = new StringSelectMenuBuilder()
                .setCustomId(id(session, 'set_color'))
                .setPlaceholder('Embed color preset')
                .addOptions(Object.entries(gm.COLOR_PRESETS)
                    .filter(([key]) => key !== 'default')
                    .map(([key, value]) => ({
                        label: key[0].toUpperCase() + key.slice(1),
                        value: String(value),
                        default: d.embed.color === value
                    })));

            return [
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_images')).setLabel('Set Image / Thumbnail / Icon URLs').setStyle(ButtonStyle.Primary).setDisabled(d.mode === 'raw')
                ),
                new ActionRowBuilder().addComponents(colorSelect),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_hex')).setLabel('Custom Hex Color').setStyle(ButtonStyle.Secondary)
                )
            ];
        }

        case 'button': {
            const styleSelect = new StringSelectMenuBuilder()
                .setCustomId(id(session, 'set_button_style'))
                .setPlaceholder('Button style')
                .addOptions(['Primary', 'Secondary', 'Success'].map(style => ({
                    label: style, value: style, default: d.button.style === style
                })));

            return [
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_button')).setLabel('Edit Label & Emoji').setStyle(ButtonStyle.Primary)
                ),
                new ActionRowBuilder().addComponents(styleSelect)
            ];
        }

        case 'requirements': {
            const requiredSelect = new RoleSelectMenuBuilder()
                .setCustomId(id(session, 'set_required_roles'))
                .setPlaceholder('Required role(s)')
                .setMinValues(0)
                .setMaxValues(MAX_ROLE_SELECT);

            const blockedSelect = new RoleSelectMenuBuilder()
                .setCustomId(id(session, 'set_blocked_roles'))
                .setPlaceholder('Blocked role(s)')
                .setMinValues(0)
                .setMaxValues(MAX_ROLE_SELECT);

            return [
                new ActionRowBuilder().addComponents(requiredSelect),
                new ActionRowBuilder().addComponents(blockedSelect),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'toggle_req_mode'))
                        .setLabel(`Mode: ${d.requirements.requiredMode === 'ANY' ? 'ANY role' : 'ALL roles'}`)
                        .setStyle(ButtonStyle.Secondary),
                    toggleButton(session, 'toggle_booster', 'Boosters only', d.requirements.boosterRequired),
                    new ButtonBuilder().setCustomId(id(session, 'edit_ages')).setLabel('Account / Join Age / Level').setStyle(ButtonStyle.Primary)
                )
            ];
        }

        case 'bonus': {
            const roleBonusSelect = new RoleSelectMenuBuilder()
                .setCustomId(id(session, 'add_role_bonus'))
                .setPlaceholder('Add a bonus-entry role...')
                .setMinValues(1)
                .setMaxValues(1);

            return [
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'add_booster_bonus')).setLabel('Set Booster Bonus').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId(id(session, 'clear_bonus')).setLabel('Clear All Bonus Rules').setStyle(ButtonStyle.Danger)
                ),
                new ActionRowBuilder().addComponents(roleBonusSelect)
            ];
        }

        case 'results': {
            return [
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_result')).setLabel('Edit Result Message & Claim Window').setStyle(ButtonStyle.Primary)
                ),
                new ActionRowBuilder().addComponents(
                    toggleButton(session, 'toggle_dm', 'Winner DM', d.dm.enabled),
                    new ButtonBuilder().setCustomId(id(session, 'edit_dm')).setLabel('Edit DM Message').setStyle(ButtonStyle.Primary).setDisabled(!d.dm.enabled)
                )
            ];
        }

        case 'advanced': {
            const templateSelect = new StringSelectMenuBuilder()
                .setCustomId(id(session, 'set_template'))
                .setPlaceholder('Template')
                .addOptions(Object.keys(gm.TEMPLATES).map(key => ({
                    label: key[0].toUpperCase() + key.slice(1),
                    value: key,
                    default: d.advanced.template === key
                })));

            return [
                new ActionRowBuilder().addComponents(
                    toggleButton(session, 'toggle_entry_count', 'Show entry count', d.advanced.showEntryCount),
                    toggleButton(session, 'toggle_edit_on_end', 'Edit message on end', d.advanced.editOnEnd)
                ),
                new ActionRowBuilder().addComponents(templateSelect),
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(id(session, 'edit_schedule')).setLabel('Schedule Start').setStyle(ButtonStyle.Primary)
                )
            ];
        }

        default:
            return [];
    }
}

function buildPanelPayload(session) {
    return {
        embeds: [buildSummaryEmbed(session)],
        components: [sectionSelectRow(session), ...buildSectionRows(session), navRow(session)]
    };
}

// Modal helpers

function textInput({ id: customId, label, style = TextInputStyle.Short, required = false, value, maxLength, placeholder }) {
    const input = new TextInputBuilder()
        .setCustomId(customId)
        .setLabel(label)
        .setStyle(style)
        .setRequired(required);

    if (value != null && value !== '') input.setValue(String(value));
    if (maxLength) input.setMaxLength(maxLength);
    if (placeholder) input.setPlaceholder(placeholder);

    return new ActionRowBuilder().addComponents(input);
}

async function promptModal(interaction, { customId, title, inputs }) {
    const modal = new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(inputs);
    await interaction.showModal(modal);

    return interaction.awaitModalSubmit({
        time: MODAL_TIMEOUT_MS,
        filter: i => i.customId === customId && i.user.id === interaction.user.id
    }).catch(() => null);
}

// Section action handlers

async function handleAction(interaction, session, action) {
    const d = session.draft;

    // Basic
    if (action === 'set_channel') {
        d.channelId = interaction.values[0];
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'set_host') {
        d.hostId = interaction.values[0];
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'edit_basic') {
        const modalId = id(session, 'modal_basic');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Basic Giveaway Info',
            inputs: [
                textInput({ id: 'prize', label: 'Prize', required: true, maxLength: 256, value: d.prize }),
                textInput({ id: 'description', label: 'Description (optional)', style: TextInputStyle.Paragraph, maxLength: 1000, value: d.description }),
                textInput({ id: 'sponsor', label: 'Sponsor (optional)', maxLength: 200, value: d.sponsor }),
                textInput({ id: 'winners', label: 'Number of winners', required: true, value: d.winnerCount, placeholder: '1' }),
                textInput({ id: 'duration', label: 'Duration (e.g. 30m, 12h, 3d, 1w)', required: true, value: d.durationMs ? formatDuration(d.durationMs) : '', placeholder: '3d' })
            ]
        });
        if (!submitted) return;

        const winners = parseInt(submitted.fields.getTextInputValue('winners'), 10);
        const durationMs = parseDuration(submitted.fields.getTextInputValue('duration'));

        const errors = [];
        if (!Number.isInteger(winners) || winners < 1 || winners > 50) errors.push('Winner count must be a whole number between 1 and 50.');
        if (!durationMs || durationMs < 10_000) errors.push('Duration must be a valid value like `30m`, `12h`, `3d` (minimum 10 seconds).');
        if (durationMs > 90 * 86_400_000) errors.push('Giveaways can run for at most 90 days.');

        if (errors.length) return submitted.reply({ content: errors.join('\n'), flags: MessageFlags.Ephemeral });

        d.prize = submitted.fields.getTextInputValue('prize').trim();
        d.description = submitted.fields.getTextInputValue('description').trim() || null;
        d.sponsor = submitted.fields.getTextInputValue('sponsor').trim() || null;
        d.winnerCount = winners;
        d.durationMs = durationMs;

        return submitted.update(buildPanelPayload(session));
    }

    // Design
    if (action === 'set_mode') {
        d.mode = interaction.values[0];
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'edit_content') {
        const modalId = id(session, 'modal_content');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Raw Message Content',
            inputs: [textInput({
                id: 'content', label: 'Message content', style: TextInputStyle.Paragraph,
                maxLength: gm.DISCORD_LIMITS.MESSAGE_CONTENT, value: d.content,
                placeholder: 'e.g. 🎉 @everyone A new giveaway just started!'
            })]
        });
        if (!submitted) return;

        d.content = submitted.fields.getTextInputValue('content').trim() || null;
        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'edit_embed_extra') {
        const modalId = id(session, 'modal_embed_extra');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Embed Author / URL',
            inputs: [
                textInput({ id: 'author', label: 'Author name (optional)', maxLength: gm.DISCORD_LIMITS.EMBED_AUTHOR_NAME, value: d.embed.author?.name }),
                textInput({ id: 'url', label: 'Embed URL (optional, title link)', value: d.embed.url })
            ]
        });
        if (!submitted) return;

        const authorName = submitted.fields.getTextInputValue('author').trim();
        const url = submitted.fields.getTextInputValue('url').trim();

        if (url && !gm.isValidHttpUrl(url)) {
            return submitted.reply({ content: 'The embed URL is not a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        d.embed.author = authorName ? { ...(d.embed.author || {}), name: authorName } : null;
        d.embed.url = url || null;

        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'toggle_mention_everyone') { d.allowedMentions.everyone = !d.allowedMentions.everyone; return interaction.update(buildPanelPayload(session)); }
    if (action === 'toggle_mention_roles') { d.allowedMentions.roles = !d.allowedMentions.roles; return interaction.update(buildPanelPayload(session)); }
    if (action === 'toggle_mention_users') { d.allowedMentions.users = !d.allowedMentions.users; return interaction.update(buildPanelPayload(session)); }

    // Images / color
    if (action === 'edit_images') {
        const modalId = id(session, 'modal_images');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Image & Icon URLs',
            inputs: [
                textInput({ id: 'image', label: 'Main image URL (optional)', value: d.embed.image, placeholder: 'https://...png' }),
                textInput({ id: 'thumbnail', label: 'Thumbnail URL (optional)', value: d.embed.thumbnail, placeholder: 'https://...png' }),
                textInput({ id: 'author_icon', label: 'Author icon URL (optional)', value: d.embed.author?.iconURL })
            ]
        });
        if (!submitted) return;

        const image = submitted.fields.getTextInputValue('image').trim();
        const thumbnail = submitted.fields.getTextInputValue('thumbnail').trim();
        const authorIcon = submitted.fields.getTextInputValue('author_icon').trim();

        const errors = [];
        for (const [label, value] of [['Main image', image], ['Thumbnail', thumbnail], ['Author icon', authorIcon]]) {
            if (value && !gm.isValidImageUrl(value)) errors.push(`${label} URL does not look like a valid, directly-linked image (png/jpg/gif/webp, or a Discord CDN link).`);
        }
        if (errors.length) return submitted.reply({ content: errors.join('\n'), flags: MessageFlags.Ephemeral });

        d.embed.image = image || null;
        d.embed.thumbnail = thumbnail || null;
        d.embed.author = authorIcon ? { ...(d.embed.author || {}), iconURL: authorIcon } : (d.embed.author ? { ...d.embed.author, iconURL: null } : null);

        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'set_color') {
        d.embed.color = parseInt(interaction.values[0], 10);
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'edit_hex') {
        const modalId = id(session, 'modal_hex');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Custom Embed Color',
            inputs: [textInput({ id: 'hex', label: 'Hex color (e.g. #5865F2)', required: true, value: `#${(d.embed.color || 0).toString(16).padStart(6, '0').toUpperCase()}` })]
        });
        if (!submitted) return;

        const normalized = gm.normalizeHexColor(submitted.fields.getTextInputValue('hex'));
        if (normalized == null) return submitted.reply({ content: 'That is not a valid hex color. Use a format like `#5865F2`.', flags: MessageFlags.Ephemeral });

        d.embed.color = normalized;
        return submitted.update(buildPanelPayload(session));
    }

    // Button
    if (action === 'edit_button') {
        const modalId = id(session, 'modal_button');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Entry Button',
            inputs: [
                textInput({ id: 'label', label: 'Button label', required: true, maxLength: gm.DISCORD_LIMITS.BUTTON_LABEL, value: d.button.label }),
                textInput({ id: 'emoji', label: 'Emoji (optional, unicode only)', value: d.button.emoji })
            ]
        });
        if (!submitted) return;

        const label = submitted.fields.getTextInputValue('label').trim();
        const emoji = submitted.fields.getTextInputValue('emoji').trim();

        if (emoji) {
            try { new ButtonBuilder().setCustomId('x').setLabel('x').setStyle(ButtonStyle.Primary).setEmoji(emoji); }
            catch { return submitted.reply({ content: 'That emoji is not valid. Use a standard unicode emoji (custom server emoji require the exact `<:name:id>` format).', flags: MessageFlags.Ephemeral }); }
        }

        d.button.label = label;
        d.button.emoji = emoji || null;
        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'set_button_style') {
        d.button.style = interaction.values[0];
        return interaction.update(buildPanelPayload(session));
    }

    // Requirements
    if (action === 'set_required_roles') { d.requirements.requiredRoleIds = interaction.values; return interaction.update(buildPanelPayload(session)); }
    if (action === 'set_blocked_roles') { d.requirements.blockedRoleIds = interaction.values; return interaction.update(buildPanelPayload(session)); }
    if (action === 'toggle_req_mode') { d.requirements.requiredMode = d.requirements.requiredMode === 'ANY' ? 'ALL' : 'ANY'; return interaction.update(buildPanelPayload(session)); }
    if (action === 'toggle_booster') { d.requirements.boosterRequired = !d.requirements.boosterRequired; return interaction.update(buildPanelPayload(session)); }

    if (action === 'edit_ages') {
        const modalId = id(session, 'modal_ages');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Age & Level Requirements',
            inputs: [
                textInput({ id: 'account_age', label: 'Min. Discord account age (days, 0 = off)', value: d.requirements.minAccountAgeDays, placeholder: '0' }),
                textInput({ id: 'join_age', label: 'Min. server membership (days, 0 = off)', value: d.requirements.minJoinAgeDays, placeholder: '0' }),
                textInput({ id: 'level', label: 'Min. XP level (0 = off)', value: d.requirements.minLevel, placeholder: '0' })
            ]
        });
        if (!submitted) return;

        const parse = (value) => {
            const n = parseInt(value.trim() || '0', 10);
            return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : null;
        };

        const accountAge = parse(submitted.fields.getTextInputValue('account_age'));
        const joinAge = parse(submitted.fields.getTextInputValue('join_age'));
        const level = parse(submitted.fields.getTextInputValue('level'));

        if (accountAge == null || joinAge == null || level == null) {
            return submitted.reply({ content: 'Each value must be a whole number (0 or more).', flags: MessageFlags.Ephemeral });
        }

        d.requirements.minAccountAgeDays = accountAge;
        d.requirements.minJoinAgeDays = joinAge;
        d.requirements.minLevel = level;
        return submitted.update(buildPanelPayload(session));
    }

    // Bonus
    if (action === 'add_booster_bonus') {
        const existing = d.bonusRules.find(r => r.type === 'booster');
        const modalId = id(session, 'modal_booster_bonus');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Booster Bonus Weight',
            inputs: [textInput({ id: 'weight', label: 'Extra entries for Server Boosters (1-20)', required: true, value: existing?.weight, placeholder: '2' })]
        });
        if (!submitted) return;

        const weight = parseInt(submitted.fields.getTextInputValue('weight'), 10);
        if (!Number.isInteger(weight) || weight < 1 || weight > 20) {
            return submitted.reply({ content: 'Weight must be a whole number between 1 and 20.', flags: MessageFlags.Ephemeral });
        }

        d.bonusRules = d.bonusRules.filter(r => r.type !== 'booster');
        d.bonusRules.push({ type: 'booster', weight });
        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'add_role_bonus') {
        const roleId = interaction.values[0];
        const existing = d.bonusRules.find(r => r.type === 'role' && r.roleId === roleId);
        const modalId = id(session, 'modal_role_bonus');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Role Bonus Weight',
            inputs: [textInput({ id: 'weight', label: `Extra entries for <@&${roleId}> (1-20)`.slice(0, 45), required: true, value: existing?.weight, placeholder: '2' })]
        });
        if (!submitted) return;

        const weight = parseInt(submitted.fields.getTextInputValue('weight'), 10);
        if (!Number.isInteger(weight) || weight < 1 || weight > 20) {
            return submitted.reply({ content: 'Weight must be a whole number between 1 and 20.', flags: MessageFlags.Ephemeral });
        }

        d.bonusRules = d.bonusRules.filter(r => !(r.type === 'role' && r.roleId === roleId));
        d.bonusRules.push({ type: 'role', roleId, weight });
        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'clear_bonus') {
        d.bonusRules = [];
        return interaction.update(buildPanelPayload(session));
    }

    // Results / DM
    if (action === 'edit_result') {
        const modalId = id(session, 'modal_result');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Result Message & Claim Window',
            inputs: [
                textInput({
                    id: 'content', label: 'Result message (optional, supports {{placeholders}})', style: TextInputStyle.Paragraph,
                    maxLength: gm.DISCORD_LIMITS.EMBED_DESCRIPTION, value: d.result.content,
                    placeholder: 'Congratulations {{winners}}! You won {{prize}}.'
                }),
                textInput({ id: 'claim', label: 'Claim window after ending (optional, e.g. 24h)', value: d.result.claimDurationMs ? formatDuration(d.result.claimDurationMs) : '', placeholder: '24h' })
            ]
        });
        if (!submitted) return;

        const content = submitted.fields.getTextInputValue('content').trim();
        const claimRaw = submitted.fields.getTextInputValue('claim').trim();
        const claimDurationMs = claimRaw ? parseDuration(claimRaw) : null;

        if (claimRaw && !claimDurationMs) {
            return submitted.reply({ content: 'Claim window must look like `24h`, `2d`, etc.', flags: MessageFlags.Ephemeral });
        }

        d.result.content = content || null;
        d.result.claimDurationMs = claimDurationMs || null;
        return submitted.update(buildPanelPayload(session));
    }

    if (action === 'toggle_dm') {
        d.dm.enabled = !d.dm.enabled;
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'edit_dm') {
        const modalId = id(session, 'modal_dm');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Winner DM Message',
            inputs: [textInput({
                id: 'message', label: 'DM message (supports {{placeholders}})', style: TextInputStyle.Paragraph,
                maxLength: gm.DISCORD_LIMITS.MESSAGE_CONTENT, value: d.dm.message,
                placeholder: '🎉 You won {{prize}} in {{guild_name}}! Giveaway ID: {{giveaway_id}}.'
            })]
        });
        if (!submitted) return;

        d.dm.message = submitted.fields.getTextInputValue('message').trim() || null;
        return submitted.update(buildPanelPayload(session));
    }

    // Advanced
    if (action === 'toggle_entry_count') { d.advanced.showEntryCount = !d.advanced.showEntryCount; return interaction.update(buildPanelPayload(session)); }
    if (action === 'toggle_edit_on_end') { d.advanced.editOnEnd = !d.advanced.editOnEnd; return interaction.update(buildPanelPayload(session)); }

    if (action === 'set_template') {
        const template = interaction.values[0];
        d.advanced.template = template;
        const preset = gm.TEMPLATES[template];
        if (preset) {
            d.embed.showDefaultFields = preset.showDefaultFields;
            if (preset.emoji !== undefined) d.button.emoji = preset.emoji;
        }
        return interaction.update(buildPanelPayload(session));
    }

    if (action === 'edit_schedule') {
        const modalId = id(session, 'modal_schedule');
        const submitted = await promptModal(interaction, {
            customId: modalId,
            title: 'Schedule Start',
            inputs: [textInput({
                id: 'delay', label: 'Start delay (blank/"now" = immediately)',
                value: d.scheduleDelayMs ? formatDuration(d.scheduleDelayMs) : '', placeholder: 'now, or 1h / 3d / 1w'
            })]
        });
        if (!submitted) return;

        const raw = submitted.fields.getTextInputValue('delay').trim().toLowerCase();
        if (!raw || raw === 'now') {
            d.scheduleDelayMs = 0;
        } else {
            const delayMs = parseDuration(raw);
            if (!delayMs || delayMs < 30_000) {
                return submitted.reply({ content: 'Start delay must be `now` or a duration of at least 30 seconds (e.g. `1h`, `3d`).', flags: MessageFlags.Ephemeral });
            }
            if (delayMs > 30 * 86_400_000) {
                return submitted.reply({ content: 'Giveaways can be scheduled at most 30 days ahead.', flags: MessageFlags.Ephemeral });
            }
            d.scheduleDelayMs = delayMs;
        }

        return submitted.update(buildPanelPayload(session));
    }

    return null;
}

// Preview / confirm / send

async function handlePreview(interaction, session) {
    const config = buildRenderConfig(session, { guildName: interaction.guild?.name, status: 'active', entryCount: 0 });
    const payload = gm.buildGiveawayMessage(config, { preview: true });

    await interaction.reply({
        content: '**Live preview** - this is rendered with the exact same code that builds the real message.',
        embeds: payload.embeds,
        components: payload.components,
        flags: MessageFlags.Ephemeral
    });
}

function buildConfirmPayload(session, errors) {
    const d = session.draft;
    const embed = embeds.card({
        title: 'Ready to publish?',
        description: errors.length
            ? `**This giveaway can't be sent yet:**\n${errors.map(e => `• ${e}`).join('\n')}`
            : 'Review the summary below, then confirm to publish.',
        fields: [
            { name: 'Channel', value: d.channelId ? `<#${d.channelId}>` : '*Not set*', inline: true },
            { name: 'Prize', value: d.prize || '*Not set*', inline: true },
            { name: 'Winners', value: String(d.winnerCount), inline: true },
            { name: 'Duration', value: d.durationMs ? formatDuration(d.durationMs) : '*Not set*', inline: true },
            { name: 'Starts', value: d.scheduleDelayMs > 0 ? `In ${formatDuration(d.scheduleDelayMs)}` : 'Immediately', inline: true }
        ],
        color: errors.length ? embeds.COLORS.warning : embeds.COLORS.success,
    });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(id(session, 'back')).setLabel('Back to Editor').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(id(session, 'preview')).setLabel('Preview').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(id(session, 'send_now')).setLabel('Confirm & Send Now').setStyle(ButtonStyle.Success).setDisabled(errors.length > 0),
        new ButtonBuilder().setCustomId(id(session, 'cancel')).setLabel('Cancel').setStyle(ButtonStyle.Danger)
    );

    return { embeds: [embed], components: [row] };
}

async function handleConfirmStep(interaction, session) {
    const config = buildRenderConfig(session, { guildName: interaction.guild?.name, status: 'active' });
    const { errors } = gm.validateConfig(config);

    if (!config.channelId) errors.unshift('Choose a target channel on the Basic section.');
    if (!session.draft.durationMs) errors.unshift('Set a duration on the Basic section.');

    return interaction.update(buildConfirmPayload(session, errors));
}

async function sendGiveawayNow(interaction, session) {
    const guild = interaction.guild;
    const channel = guild.channels.cache.get(session.draft.channelId);

    if (!channel?.isTextBased?.()) {
        return interaction.update({ ...buildConfirmPayload(session, ['The selected channel no longer exists or is not a text channel.']) });
    }

    const botMember = guild.members.me;
    const perms = botMember && channel.permissionsFor(botMember);
    if (!perms?.has(PermissionFlagsBits.SendMessages) || !perms?.has(PermissionFlagsBits.EmbedLinks)) {
        return interaction.update(buildConfirmPayload(session, [`I need **Send Messages** and **Embed Links** in <#${channel.id}> to post this giveaway.`]));
    }

    const opts = draftToCreateOpts(session);
    const giveaway = giveaways.createGiveaway(opts);

    if (giveaway.status === giveaways.STATUS.SCHEDULED) {
        destroySession(session.id);
        return interaction.update({
            embeds: [embeds.success('Giveaway Scheduled', `Giveaway **#${giveaway.id}** for **${opts.prize}** will post in <#${channel.id}> <t:${Math.floor(giveaway.scheduled_post_at / 1000)}:R>.`)],
            components: []
        });
    }

    const payload = giveaways.buildGiveawayPayload(giveaway, { guildName: guild.name });
    const message = await channel.send(payload).catch(() => null);

    if (!message) {
        await giveaways.cancelGiveaway(interaction.client, giveaway, interaction.user, 'Failed to post announcement message');
        return interaction.update(buildConfirmPayload(session, ['I created the giveaway but failed to post it - it has been cancelled. Check my channel permissions and try again.']));
    }

    giveaways.setMessageId(giveaway.id, message.id);
    destroySession(session.id);

    return interaction.update({
        embeds: [embeds.success('Giveaway Live', `Giveaway **#${giveaway.id}** for **${opts.prize}** is live in <#${channel.id}>, ending <t:${Math.floor(giveaway.ends_at / 1000)}:R>.`)],
        components: []
    });
}

// Session lifecycle / collector

function destroySession(sessionId) {
    const session = sessions.get(sessionId);
    if (session?.collector && !session.collector.ended) session.collector.stop('done');
    sessions.delete(sessionId);
}

/**
 * Entry point called from commands/giveaway.js's `create` subcommand.
 * Opens the builder as an ephemeral, interactive message owned
 * exclusively by the invoking staff member (see the collector filter
 * below) - nothing is written to the database until they explicitly
 * confirm.
 */
async function startBuilder(interaction, { prize, winnerCount, durationMs, attachmentUrl, prefill }) {
    const existing = findOpenSession(interaction.user.id, interaction.guild.id);
    if (existing) {
        // Defensive: a session whose collector has already ended (or
        // was somehow never attached) has no way left to remove
        // itself. Rather than trust the map blindly and permanently
        // block this user, verify it's actually still live before
        // honoring the guard.
        if (existing.collector && !existing.collector.ended) {
            return interaction.reply({
                content: 'You already have an open giveaway builder. Finish or cancel it before starting another.',
                flags: MessageFlags.Ephemeral
            });
        }
        logger.warn(`Clearing a stale giveaway builder session for ${interaction.user.id} that outlived its collector`);
        destroySession(existing.id);
    }

    const session = {
        id: makeSessionId(),
        userId: interaction.user.id,
        guildId: interaction.guild.id,
        section: 'basic',
        giveawayId: null,
        createdAt: Date.now(),
        draft: defaultDraft({
            prize, winnerCount, durationMs, prefill,
            channelId: interaction.channel?.id,
            hostId: interaction.user.id
        })
    };

    if (attachmentUrl) session.draft.embed.image = attachmentUrl;

    // Registered before the reply below so findOpenSession can guard
    // against a double-open race - which makes the try/catch around
    // everything from here down load-bearing, not decorative: if
    // ANYTHING between here and the collector existing throws, this
    // entry would otherwise sit in `sessions` forever with nothing
    // left able to remove it (no collector has been created yet to
    // ever fire 'end'), permanently locking the user out of
    // `/giveaway create` until the bot restarts. This is exactly what
    // happened before this fix - see the "already open" report this
    // patched.
    sessions.set(session.id, session);

    try {
        await interaction.reply({ ...buildPanelPayload(session), flags: MessageFlags.Ephemeral });
        const message = await interaction.fetchReply();

        const collector = message.createMessageComponentCollector({ idle: SESSION_IDLE_MS });
        session.collector = collector;

        collector.on('collect', async (component) => {
            if (component.user.id !== session.userId) {
                return component.reply({ content: 'Only the person who started this builder can use it.', flags: MessageFlags.Ephemeral });
            }

            const [, action] = component.customId.split(':');

            try {
                if (action === 'section') {
                    session.section = component.values[0];
                    return await component.update(buildPanelPayload(session));
                }
                if (action === 'preview') return await handlePreview(component, session);
                if (action === 'confirm') return await handleConfirmStep(component, session);
                if (action === 'back') return await component.update(buildPanelPayload(session));
                if (action === 'send_now') return await sendGiveawayNow(component, session);
                if (action === 'cancel') {
                    destroySession(session.id);
                    return await component.update({ embeds: [embeds.neutral('Giveaway Builder Cancelled', 'Nothing was posted.')], components: [] });
                }

                await handleAction(component, session, action);
            } catch (error) {
                logger.error('Giveaway builder action failed', { action, err: error?.message });
                await component.reply({ content: 'Something went wrong handling that action. The builder is still open - try again.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
        });

        collector.on('end', async (_collected, reason) => {
            sessions.delete(session.id);
            if (reason === 'time' || reason === 'idle') {
                await message.edit({
                    embeds: [embeds.neutral('Giveaway Builder Expired', 'This builder timed out from inactivity. Run `/giveaway create` again to start over.')],
                    components: []
                }).catch(() => {});
            }
        });
    } catch (error) {
        // Anything failing before the collector exists - a bad
        // component payload, a Discord API error, a dropped
        // interaction token - must not leave an orphaned session
        // behind. Clean up unconditionally and surface a real error
        // instead of silently locking the user out.
        logger.error('Failed to open giveaway builder', { err: error?.message });
        destroySession(session.id);

        const failurePayload = { content: 'Something went wrong opening the giveaway builder. Please try again.', flags: MessageFlags.Ephemeral };
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(failurePayload).catch(() => {});
        } else {
            await interaction.reply(failurePayload).catch(() => {});
        }
    }
}

// SAFETY-NET SWEEP
//
// The collector's own 'idle' timeout (see SESSION_IDLE_MS above) and
// the try/catch in startBuilder are the two normal ways a session
// gets cleaned up. This sweep exists purely as a backstop against a
// case neither of those catches - belt-and-suspenders so a stuck
// session can never again require a bot restart to clear, regardless
// of what causes it.

const MAX_SESSION_AGE_MS = SESSION_IDLE_MS + 5 * 60_000;

setInterval(() => {
    const cutoff = Date.now() - MAX_SESSION_AGE_MS;
    for (const [sessionId, session] of sessions) {
        if (session.createdAt < cutoff) {
            logger.warn(`Force-clearing stale giveaway builder session ${sessionId} (owner ${session.userId})`);
            destroySession(sessionId);
        }
    }
}, 60_000).unref();

module.exports = { startBuilder };
