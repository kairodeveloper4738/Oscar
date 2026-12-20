'use strict';

const fs = require('fs');
const path = require('path');
const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    PermissionFlagsBits,
    ChannelType
} = require('discord.js');
const app = require('../config/app');
const permission = require('../config/permission');
const db = require('../services/database');
const logger = require('./logger');
const embeds = require('./embeds');
const { createTranscriptBundle } = require('./transcriptService');
const ticketNaming = require('./ticketNaming');
const ticketSettings = require('../services/ticketSettings');
const serverNumbers = require('../services/serverNumbers');

const DATA_DIR = app.paths.data;
const DATA_FILE = path.join(DATA_DIR, 'tickets.json');

const CATEGORY_ID = app.ticket.categoryId;
const LOG_CHANNEL_ID = app.ticket.logChannelId;
const TRANSCRIPT_CHANNEL_ID = app.ticket.transcriptChannelId || app.ticket.logChannelId;
const MAX_OPEN_TICKETS = app.ticket.maxOpenTickets || 1;

// Minimum time between "Ping Staff" pings on the same ticket, so a
// waiting user (or an impatient staff member) can't spam the staff role.
const PING_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ nextNumber: 1, tickets: {} }, null, 2));
}

// PRIORITY LEVELS
// Staff-adjustable, purely informational for now (surfaced in the
// embed, the transcript, and the ticket log) but structured so a
// future auto-escalation / SLA job can read `weight` directly.

const PRIORITIES = {
    low: { key: 'low', label: 'Low', color: 0x99AAB5, weight: 0 },
    medium: { key: 'medium', label: 'Medium', color: 0x5865F2, weight: 1 },
    high: { key: 'high', label: 'High', color: 0xF59E0B, weight: 2 },
    urgent: { key: 'urgent', label: 'Urgent', color: 0xED4245, weight: 3 }
};
const DEFAULT_PRIORITY = 'medium';

function getPriorityConfig(key) {
    return PRIORITIES[key] || PRIORITIES[DEFAULT_PRIORITY];
}

// Storage

function load() {
    try {
        const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        data.tickets ||= {};
        data.nextNumber ||= 1;
        return data;
    } catch {
        return { nextNumber: 1, tickets: {} };
    }
}

function save(data) {
    const temp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temp, DATA_FILE);
}

// STAFF ROLE RESOLUTION
//
// A hardcoded fallback role ID used to live here. That role was
// later deleted from the Discord server, and because the old code
// trusted the ID blindly, every ticket-creating action that touched
// it (permission overwrites, role mentions) started throwing,
// "Unable to create your ticket." Tickets must never be able to
// break just because a role was renamed/deleted/never configured.
//
// Resolution order (first tier that yields at least one role VALID
// IN THIS GUILD wins - lower tiers are not consulted):
//   1. TICKET_STAFF_ROLE_IDS env var (explicit, ticket-specific)
//   2. Per-guild DB override (/serverconfig ticketstaffrole)
//   3. Oscar's general staff/moderator role config
//      (config/permission.js roles.staff/roles.moderator, plus any
//      STAFF_ROLE_IDS/MODERATOR_ROLE_IDS env lists)
//   4. Nothing configured anywhere: return [] rather than throwing.
//      Ticket creation proceeds with no staff overwrite/ping, staff
//      are shown a fallback notice, and a warning is logged so an
//      admin can configure a role afterward.
//
// Every ID from every tier is validated against the guild's live
// role cache before use - an ID that doesn't resolve to a real role
// in this guild is silently dropped, never used in a permission
// overwrite or a `<@&id>` mention.

function validRoleIds(guild, ids) {
    if (!guild || !Array.isArray(ids)) return [];
    return ids.filter(id => id && guild.roles.cache.has(id));
}

let warnedGuilds = new Set();

function resolveStaffRoleIds(guild) {
    if (!guild) return [];

    const tiers = [
        app.ticket.staffRoleIds,
        db.getTicketStaffRoleIds(guild.id),
        [
            permission.roles?.staff,
            permission.roles?.moderator,
            ...app.staffRoleIds,
            ...app.moderatorRoleIds
        ].filter(Boolean)
    ];

    for (const tier of tiers) {
        const valid = validRoleIds(guild, tier);
        if (valid.length) return [...new Set(valid)];
    }

    // Nothing usable in any tier. Log once per guild per process
    // (not once per ticket) so a busy server doesn't spam the log.
    if (!warnedGuilds.has(guild.id)) {
        warnedGuilds.add(guild.id);
        logger.warn(
            `Ticket system: no valid staff role configured for guild ${guild.id}. ` +
            `Tickets will be created without a staff overwrite/ping until one is ` +
            `set via TICKET_STAFF_ROLE_IDS or /serverconfig ticketstaffrole.`
        );
    }

    return [];
}

function getStaffRoleIds(guild) { return resolveStaffRoleIds(guild); }

function isTicketStaff(member) {
    if (!member) return false;
    if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
    const staffRoleIds = resolveStaffRoleIds(member.guild);
    return staffRoleIds.some(id => member.roles?.cache?.has(id));
}

function getTicketByChannel(channelId) {
    return Object.values(load().tickets).find(t => t.channelId === channelId) || null;
}

function getOpenTicketByUser(guildId, userId) {
    return Object.values(load().tickets).find(t =>
        t.guildId === guildId && t.userId === userId &&
        t.status !== 'deleted' && t.status !== 'closed'
    ) || null;
}

function countOpenTicketsByUser(guildId, userId) {
    return Object.values(load().tickets).filter(t =>
        t.guildId === guildId && t.userId === userId &&
        t.status !== 'deleted' && t.status !== 'closed'
    ).length;
}

// Ticket numbers for channel names. Both numbers are kept per server and only
// ever go up, so deleting a ticket never hands its number to the next one.
// A server that already has tickets starts counting from what it has.
function countersFor(data, guildId) {
    data.counters ||= {};

    if (!data.counters[guildId]) {
        const own = Object.values(data.tickets).filter(t => t.guildId === guildId);
        const types = {};

        for (const ticket of own) {
            const key = ticketNaming.typeOf(ticket.categoryKey);
            types[key] = (types[key] || 0) + 1;
        }

        data.counters[guildId] = { total: own.length, types };
    }

    return data.counters[guildId];
}

function reserveNumbers(guildId, typeKey) {
    const data = load();
    const counters = countersFor(data, guildId);

    counters.total += 1;
    counters.types[typeKey] = (counters.types[typeKey] || 0) + 1;
    save(data);

    return { total: counters.total, typeNumber: counters.types[typeKey] };
}

// Hands the numbers back when the channel could not be created, but only if
// nobody has taken a later number in the meantime.
function releaseNumbers(guildId, typeKey, reserved) {
    const data = load();
    const counters = data.counters?.[guildId];
    if (!counters) return;

    if (counters.total === reserved.total) counters.total -= 1;
    if (counters.types[typeKey] === reserved.typeNumber) counters.types[typeKey] -= 1;
    save(data);
}

// Discord allows 50 channels in a category.
function usableCategory(guild, id) {
    const channel = id ? guild.channels.cache.get(id) : null;
    return channel?.type === ChannelType.GuildCategory && channel.children.cache.size < 50 ? channel : null;
}

/**
 * The Discord category a new ticket opens in: the one set for its type, then the
 * server's default, then TICKET_CATEGORY_ID. A category that was deleted or is
 * full is skipped instead of failing the ticket.
 */
function resolveParent(guild, typeKey) {
    const own = ticketSettings.get(guild.id, typeKey)?.category_id;
    const fallback = ticketSettings.get(guild.id, ticketSettings.DEFAULT_TYPE)?.category_id;

    if (own && !usableCategory(guild, own) && !warnedGuilds.has(`cat:${guild.id}:${typeKey}`)) {
        warnedGuilds.add(`cat:${guild.id}:${typeKey}`);
        logger.warn(`Ticket system: the category set for ${typeKey} tickets in guild ${guild.id} is missing or full; using the next one.`);
    }

    for (const id of [own, fallback, CATEGORY_ID]) {
        const category = usableCategory(guild, id);
        if (category) return category;
    }

    return null;
}

function updateTicket(ticketId, patch) {
    const data = load();
    if (!data.tickets[ticketId]) return null;
    data.tickets[ticketId] = { ...data.tickets[ticketId], ...patch };
    save(data);
    return data.tickets[ticketId];
}

// Single source of truth for writing to a ticket's audit trail. Every
// state change (claim, close, priority, etc.) must call this exactly
// once - callers must NOT also write the same event through another
// path, or the timeline (and transcript) ends up with duplicate rows.
function appendEvent(ticketId, action, actor, details = null) {
    const data = load();
    const ticket = data.tickets[ticketId];
    if (!ticket) return null;
    ticket.events ||= [];
    ticket.events.push({
        action,
        actorId: actor?.id || null,
        actorLabel: actor?.tag || actor?.username || (actor ? String(actor) : 'System'),
        at: new Date().toISOString(),
        details: details ? String(details).slice(0, 1000) : null
    });
    if (ticket.events.length > 500) ticket.events = ticket.events.slice(-500);
    save(data);
    return ticket;
}

function getAllTickets() { return Object.values(load().tickets); }

function getCategoryConfig(key) {
    try {
        const ticket = require('../commands/ticket');
        return ticket.CATEGORIES[key] || null;
    } catch { return null; }
}

function getCategoryBreadcrumb(key) {
    try {
        const ticket = require('../commands/ticket');
        return typeof ticket.getBreadcrumb === 'function' ? ticket.getBreadcrumb(key) : null;
    } catch { return null; }
}

// Embeds & components

function statusLabel(status) {
    if (status === 'open') return 'Open';
    if (status === 'closed') return 'Closed';
    if (status === 'deleted') return 'Deleted';
    return status;
}

// Renders the pinned ticket message. Fields carry the structured
// data (category/priority/status/claim + each submitted answer)
// rather than a narrative wall of text, so staff can scan it in a
// glance instead of reading a paragraph to find the one detail they
// need.
function makeTicketEmbed(ticket) {
    const category = getCategoryConfig(ticket.categoryKey);
    const priority = getPriorityConfig(ticket.priority);
    const breadcrumb = getCategoryBreadcrumb(ticket.categoryKey) || category?.label || ticket.categoryKey;

    const answerEntries = Object.entries(ticket.answers || {})
        .filter(([, value]) => value !== undefined && value !== null && value !== '');

    const fields = [
        { name: 'Category', value: breadcrumb, inline: true },
        { name: 'Priority', value: priority.label, inline: true },
        { name: 'Opened by', value: `${ticket.userMention} (${ticket.userId})`, inline: true },
        { name: 'Status', value: statusLabel(ticket.status), inline: true },
        { name: 'Claimed by', value: ticket.claimedByMention || 'Unclaimed', inline: true },
        { name: 'Created', value: `<t:${Math.floor(new Date(ticket.createdAt).getTime() / 1000)}:R>`, inline: true }
    ];

    for (const [key, value] of answerEntries) {
        fields.push({ name: humanizeKey(key), value: String(value).slice(0, 1024) });
    }

    if (ticket.status === 'closed' && ticket.closingNote) {
        fields.push({ name: 'Closing note', value: ticket.closingNote.slice(0, 1024) });
    }

    return new EmbedBuilder()
        .setColor(category?.color || priority.color)
        .setTitle(`${ticket.guildName || 'Server'} Support`)
        .setDescription(`Thanks for contacting ${ticket.guildName || 'the server'} support team. Please describe the issue clearly and provide any relevant information.`)
        .addFields(fields);
}

function humanizeKey(key) {
    return key.replace(/_/g, ' ').replace(/\b\w/g, x => x.toUpperCase());
}

// Every control a ticket can expose. Buttons carry no decorative
// emoji - labels alone are enough, and it keeps the transcript replay
// (which renders these exact components) reading cleanly. Actual
// authorization (staff-only claim/close/delete/priority) is enforced
// in each command's handleButton - these components only encode what
// state the ticket is in, not who is allowed to press what.
function makeTicketButtons(ticket) {
    if (ticket.status === 'open') {
        const controlRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('oscar_ticket_claim')
                .setLabel(ticket.claimedById ? 'Unclaim' : 'Claim')
                .setStyle(ticket.claimedById ? ButtonStyle.Secondary : ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId('oscar_ticket_close')
                .setLabel('Close Ticket')
                .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
                .setCustomId(ticket.locked ? 'oscar_ticket_unlock' : 'oscar_ticket_lock')
                .setLabel(ticket.locked ? 'Unlock' : 'Lock')
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId('oscar_ticket_history')
                .setLabel('Review History')
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId('oscar_ticket_ping')
                .setLabel('Ping Staff')
                .setStyle(ButtonStyle.Secondary)
        );

        const priorityRow = new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('oscar_ticket_priority')
                .setPlaceholder(`Priority: ${getPriorityConfig(ticket.priority).label}`)
                .addOptions(Object.values(PRIORITIES).map(p => ({
                    label: p.label,
                    value: p.key,
                    default: (ticket.priority || DEFAULT_PRIORITY) === p.key
                })))
        );

        return [controlRow, priorityRow];
    }

    if (ticket.status === 'closed') {
        // Delete is ONLY available once a ticket has been closed.
        return [new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('oscar_ticket_reopen')
                .setLabel('Reopen')
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId('oscar_ticket_delete')
                .setLabel('Delete Ticket')
                .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
                .setCustomId('oscar_ticket_history')
                .setLabel('Review History')
                .setStyle(ButtonStyle.Secondary)
        )];
    }

    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('oscar_ticket_deleted_noop')
            .setLabel('Ticket Deleted')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true)
    )];
}

// Locates and edits the pinned control message in a ticket channel
// so its embed/components reflect the ticket's latest state.
async function refreshTicketMessage(channel, ticket) {
    if (!ticket.messageId) return null;
    const message = await channel.messages.fetch(ticket.messageId).catch(() => null);
    if (!message) return null;
    return message.edit({
        embeds: [makeTicketEmbed(ticket)],
        components: makeTicketButtons(ticket)
    }).catch(() => null);
}

// Ephemeral, read-only audit trail. Unlike claim/close/delete/priority
// this is available to the ticket owner as well as staff - reviewing
// your own history doesn't change anything, so there's nothing to gate.
function makeTicketHistoryEmbed(ticket) {
    const lines = (ticket.events || []).map(event => {
        const ts = Math.floor(new Date(event.at).getTime() / 1000);
        const base = `<t:${ts}:f> - **${humanizeKey(event.action)}** by ${event.actorLabel || 'System'}`;
        return event.details ? `${base}\n> ${event.details}` : base;
    });

    return new EmbedBuilder()
        .setColor(embeds.COLORS.neutral)
        .setTitle(`Ticket History - ${ticket.ticketId}`)
        .setDescription(lines.length ? lines.join('\n\n').slice(0, 4000) : 'No recorded events yet.')
        
}

// Lifecycle

async function createTicket({ guild, user, categoryKey, category, answers }) {
    const typeKey = ticketNaming.typeOf(categoryKey);
    const reserved = reserveNumbers(guild.id, typeKey);

    // The server's number is normally handed out when it posts its panel. This
    // covers a panel that was posted before server numbers existed.
    const serverNumber = serverNumbers.assign(guild.id);

    // The ID, the channel name and everything Oscar shows or sends about this
    // ticket (the closing DM, the transcript, the log) use this one text.
    const naming = {
        username: user.username,
        total: reserved.total,
        typeKey,
        typeNumber: reserved.typeNumber,
        code: ticketSettings.get(guild.id, typeKey)?.code,
        serverNumber
    };
    const ticketId = ticketNaming.ticketId(naming);
    const staffRoleIds = resolveStaffRoleIds(guild);

    const overwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: user.id, allow: [
            PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks
        ] }
    ];

    for (const roleId of staffRoleIds) {
        overwrites.push({
            id: roleId,
            allow: [
                PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles,
                PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages
            ]
        });
    }

    const parent = resolveParent(guild, typeKey);

    let channel;

    try {
        channel = await guild.channels.create({
            name: ticketNaming.channelName(naming),
            type: ChannelType.GuildText,
            parent: parent?.id,
            topic: `OSCAR_TICKET | ${ticketId} | OWNER:${user.id} | CATEGORY:${categoryKey}`,
            permissionOverwrites: overwrites,
            reason: `Oscar ticket ${ticketId}`
        });
    } catch (error) {
        releaseNumbers(guild.id, typeKey, reserved);
        throw error;
    }

    const ticket = {
        ticketId,
        guildId: guild.id,
        guildName: guild.name,
        channelId: channel.id,
        messageId: null,
        userId: user.id,
        userMention: `<@${user.id}>`,
        categoryKey,
        number: reserved.total,
        typeNumber: reserved.typeNumber,
        serverNumber,
        status: 'open',
        priority: DEFAULT_PRIORITY,
        claimedById: null,
        claimedByMention: null,
        locked: false,
        closingNote: null,
        createdAt: new Date().toISOString(),
        closedAt: null,
        deletedAt: null,
        transcriptSent: false,
        transcriptSentAt: null,
        lastPingAt: null,
        events: [],
        answers
    };

    // Read the file again here: other tickets can be created while the channel
    // above was being made, and saving an older copy would drop them.
    const latest = load();
    latest.tickets[ticketId] = ticket;
    save(latest);

    // NOTE: the "created" event is written exactly once, by logAction()
    // below. An earlier version of this function also called
    // appendEvent() directly here, which produced two near-identical
    // "created" rows a couple of seconds apart in every ticket's
    // timeline and transcript. Do not add a second call.

    const message = await channel.send({
        // No staff configured for this guild yet: mention the user only
        // - never emit `<@&id>` for an ID we haven't validated exists.
        content: staffRoleIds.length
            ? `${user} ${staffRoleIds.map(id => `<@&${id}>`).join(' ')}`
            : `${user}`,
        embeds: [makeTicketEmbed(ticket)],
        components: makeTicketButtons(ticket)
    });
    await message.pin().catch(() => {});

    updateTicket(ticketId, { messageId: message.id });
    ticket.messageId = message.id;

    await channel.send({
        embeds: [new EmbedBuilder()
            .setColor(category.color || embeds.COLORS.primary)
            .setTitle('Ticket Guidelines')
            .setDescription(
                '• Please stay on-topic.\n' +
                '• Do not spam staff - someone will be with you shortly.\n' +
                '• Upload screenshots/videos when useful.\n' +
                '• Never send passwords or sensitive information.\n' +
                '• Only staff can claim, lock, set priority, close, and delete this ticket. It can only be ' +
                '**deleted after being closed**.\n\n' +
                `**Ticket ID:** \`${ticketId}\``
            )]
    });

    await logAction(guild, ticket, 'created', user, `Category: ${category.label}`);
    return ticket;
}

async function logAction(guild, ticket, action, actor, details = null) {
    appendEvent(ticket.ticketId, action, actor, details);
    if (!LOG_CHANNEL_ID) return;
    const channel = guild.channels.cache.get(LOG_CHANNEL_ID);
    if (!channel) return;

    const colors = {
        deleted: embeds.COLORS.danger, closed: embeds.COLORS.warning, reopened: embeds.COLORS.success,
        claimed: embeds.COLORS.info, unclaimed: embeds.COLORS.info, locked: embeds.COLORS.danger,
        unlocked: embeds.COLORS.success, priority_changed: embeds.COLORS.warning, pinged: embeds.COLORS.warning
    };

    const embed = new EmbedBuilder()
        .setColor(colors[action] || embeds.COLORS.info)
        .setTitle(`Ticket ${humanizeKey(action)}`)
        .addFields(
            { name: 'Ticket', value: `\`${ticket.ticketId}\``, inline: true },
            { name: 'Category', value: (ticket.categoryKey || '').replace(/_/g, ' '), inline: true },
            { name: 'User', value: `<@${ticket.userId}>`, inline: true },
            { name: 'Actor', value: actor ? `${actor}` : 'System', inline: true },
            { name: 'Channel', value: `<#${ticket.channelId}>`, inline: true }
        );
    if (details) embed.addFields({ name: 'Details', value: String(details).slice(0, 1024) });
    await channel.send({ embeds: [embed] }).catch(() => {});
}

async function sendTicketTranscript(channel, ticket, { force = false } = {}) {
    try {
        if (ticket.transcriptSent && !force) return { ok: true, skipped: true };

        const category = getCategoryConfig(ticket.categoryKey);
        const categoryLabel = category?.label || (ticket.categoryKey || '').replace(/_/g, ' ');
        const guild = channel.guild;
        const user = await guild.members.fetch(ticket.userId).catch(() => null);
        const claimer = ticket.claimedById
            ? await guild.members.fetch(ticket.claimedById).catch(() => null)
            : null;

        // A member who left the server before the ticket closed can still be
        // sent the transcript, so fall back to fetching the account itself.
        const owner = user?.user ?? await guild.client.users.fetch(ticket.userId).catch(() => null);

        const bundle = await createTranscriptBundle(channel, ticket, {
            category: categoryLabel,
            ownerLabel: owner?.tag || `<@${ticket.userId}>`,
            claimerLabel: claimer?.user?.tag || (ticket.claimedById ? `<@${ticket.claimedById}>` : null)
        });

        const stats = bundle.data.stats;
        const closerId = ticket.closedById || ticket.claimedById || null;
        const closedBy = closerId ? `**Closed by:** <@${closerId}>` : null;
        const note = ticket.closingNote
            ? `**Closing note:**\n${String(ticket.closingNote).split('\n').map(line => `> ${line}`).join('\n')}`
            : null;

        const fields = [
            { name: 'Ticket', value: `\`${ticket.ticketId}\``, inline: true },
            { name: 'Category', value: categoryLabel, inline: true },
            { name: 'Messages', value: String(stats.messages), inline: true },
            { name: 'Attachments', value: String(stats.attachments), inline: true },
            { name: 'Duration', value: bundle.data.duration, inline: true },
            { name: 'Participants', value: String(stats.uniqueUsers), inline: true }
        ];

        const howToOpen = 'Download the attached .zip and extract it, then open the .html file in your browser to view the full transcript.';

        // The ticket ID is in the fields below, so the text does not repeat it.
        const ownerEmbed = new EmbedBuilder()
            .setColor(category?.color || embeds.COLORS.primary)
            .setTitle('Your ticket has been closed')
            .setDescription(
                [
                    `Thanks for taking the time to contact **${guild.name} Support**. We've attached the transcript so you can revisit the conversation if you need it.`,
                    [closedBy, note].filter(Boolean).join('\n\n'),
                    howToOpen
                ].filter(Boolean).join('\n\n')
            )
            .addFields(fields);

        // Staff who handled the ticket get their own wording, since it was not their ticket.
        const staffEmbed = EmbedBuilder.from(ownerEmbed)
            .setTitle('A ticket you handled was closed')
            .setDescription(
                [
                    `The ticket from <@${ticket.userId}> in **${guild.name}** was closed. The transcript is attached.`,
                    [closedBy, note].filter(Boolean).join('\n\n'),
                    howToOpen
                ].filter(Boolean).join('\n\n')
            );

        // DM the transcript to the ticket owner and (if different) whoever claimed it.
        // Sent as a .zip (see transcriptService.js) - Discord never runs its inline
        // text/code preview on a .zip, and it's never spoiler-blurred either, so it
        // just shows as a normal downloadable file. Extracting it restores the real
        // .html/.txt/.json exports. The same zip also goes to the staff archive
        // channel below, so both places behave identically.
        const dmAttachment = bundle.dmAttachment;
        const send = async (target, embed) => Boolean(await target.send({ embeds: [embed], files: [dmAttachment] }).catch(() => null));

        const ownerDelivered = owner ? await send(owner, ownerEmbed) : false;
        if (claimer?.user && claimer.id !== ticket.userId) await send(claimer.user, staffEmbed);

        if (TRANSCRIPT_CHANNEL_ID) {
            const archiveChannel = guild.channels.cache.get(TRANSCRIPT_CHANNEL_ID);
            if (archiveChannel) {
                await archiveChannel.send({
                    embeds: [EmbedBuilder.from(ownerEmbed).setTitle('Ticket archive').setDescription(
                        `Complete archive for **${ticket.ticketId}**.\n\n` +
                        `Download the attached .zip and extract it to get the html, txt, and json exports.`
                    )],
                    files: bundle.attachments
                }).catch(() => {});
            }
        }

        updateTicket(ticket.ticketId, {
            transcriptSent: true,
            transcriptSentAt: new Date().toISOString(),
            transcriptStats: stats
        });

        return { ok: true, stats, ownerDelivered };
    } catch (error) {
        console.error('[Oscar Ticket] Transcript error:', error);
        return { ok: false, error: error.message || 'Failed to generate or deliver the transcript.' };
    }
}

// Atomic check-and-set claim.
//
// RACE CONDITION FIX: the caller (commands/ticket-claim.js) reads the
// ticket, then does `await interaction.deferUpdate()` before deciding
// whether to claim - that await is a real event-loop yield point, so
// two staff members clicking "Claim" within milliseconds of each
// other can both observe claimedById === null and both proceed to
// call this function, previously overwriting each other's claim
// (last write wins) while both were told they'd successfully claimed
// it. load()/save() here are plain synchronous fs calls with no
// await between the re-read and the write, so this whole
// check-then-set is a single atomic step from the event loop's
// perspective - whichever click reaches here first wins, and every
// later one is correctly told the ticket is already claimed (using
// the fresh claimedById, not the caller's stale pre-deferUpdate
// read).
async function claimTicket(channel, ticket, actor) {
    const data = load();
    const current = data.tickets[ticket.ticketId];

    if (!current) {
        return { ok: false, reason: 'not_found' };
    }

    if (current.claimedById) {
        return { ok: false, reason: 'already_claimed', ticket: current };
    }

    current.claimedById = actor.id;
    current.claimedByMention = `<@${actor.id}>`;
    save(data);

    await refreshTicketMessage(channel, current);
    await logAction(channel.guild, current, 'claimed', actor);

    return { ok: true, ticket: current };
}

async function unclaimTicket(channel, ticket, actor) {
    const updated = updateTicket(ticket.ticketId, {
        claimedById: null,
        claimedByMention: null
    });
    await refreshTicketMessage(channel, updated);
    await logAction(channel.guild, updated, 'unclaimed', actor);
    return updated;
}

async function setPriority(channel, ticket, priorityKey, actor) {
    const config = getPriorityConfig(priorityKey);
    const updated = updateTicket(ticket.ticketId, { priority: config.key });
    await refreshTicketMessage(channel, updated);
    await logAction(channel.guild, updated, 'priority_changed', actor, `Priority set to ${config.label}`);
    return updated;
}

async function setLocked(channel, ticket, locked, actor) {
    await channel.permissionOverwrites.edit(ticket.userId, {
        SendMessages: locked ? false : true
    }).catch(() => {});

    const updated = updateTicket(ticket.ticketId, { locked });
    await refreshTicketMessage(channel, updated);
    await logAction(channel.guild, updated, locked ? 'locked' : 'unlocked', actor);
    return updated;
}

// Pings the staff role in-channel when a ticket has gone unanswered.
// Rate-limited to one ping per ticket per PING_COOLDOWN_MS, regardless
// of who presses the button, so it can't be used to spam staff.
async function pingStaffForTicket(channel, ticket, actor) {
    const lastPingMs = ticket.lastPingAt ? new Date(ticket.lastPingAt).getTime() : 0;
    const elapsed = Date.now() - lastPingMs;

    if (lastPingMs && elapsed < PING_COOLDOWN_MS) {
        return { ok: false, retryAfterMs: PING_COOLDOWN_MS - elapsed };
    }

    const updated = updateTicket(ticket.ticketId, { lastPingAt: new Date().toISOString() });
    const staffRoleIds = resolveStaffRoleIds(channel.guild);
    const roleMentions = staffRoleIds.map(id => `<@&${id}>`).join(' ');

    await channel.send({
        content: `${roleMentions || 'Staff'} - ${actor} is still waiting for a response on **${ticket.ticketId}**. Please take a look when you can.`,
        allowedMentions: { roles: staffRoleIds, users: [] }
    }).catch(() => {});

    await logAction(channel.guild, updated, 'pinged', actor);
    return { ok: true, updated };
}

async function closeTicketFlow(channel, ticket, actor, note = null) {
    const updated = updateTicket(ticket.ticketId, {
        status: 'closed',
        closedAt: new Date().toISOString(),
        closedById: actor.id,
        closingNote: note || null
    });

    // Once closed, the ticket owner loses access entirely - they can no
    // longer view or message in the channel, only staff (whose overwrites
    // were never touched) can. Denying ViewChannel also makes SendMessages
    // moot, but we deny both explicitly so it's unambiguous either way.
    await channel.permissionOverwrites.edit(ticket.userId, {
        ViewChannel: false,
        SendMessages: false
    }).catch(() => {});

    await refreshTicketMessage(channel, updated);
    await logAction(channel.guild, updated, 'closed', actor, note || undefined);
    const transcript = await sendTicketTranscript(channel, updated, { force: true });

    // Say what really happened: the owner may have DMs closed, or have left the server.
    const delivery = transcript.ok && transcript.ownerDelivered
        ? 'A transcript has been sent to the ticket owner\'s DMs.'
        : 'The transcript could not be sent to the ticket owner\'s DMs.';

    await channel.send({
        embeds: [new EmbedBuilder()
            .setColor(embeds.COLORS.warning)
            .setDescription(
                `This ticket was closed by ${actor}.` +
                (note ? `\n**Closing note:** ${note}` : '') +
                `\n\n${delivery} Staff can **Reopen** or **Delete** this ticket below.`
            )]
    }).catch(() => {});

    // Ask the owner to rate the support they got. Skipped for tickets closed
    // by the bot itself for inactivity, where nobody was helping.
    if (actor.id !== channel.client.user?.id) {
        require('../services/ticketFeedback').request(channel.client, updated, channel.guild.name).catch(() => {});
    }

    return updated;
}

async function reopenTicketFlow(channel, ticket, actor) {
    const updated = updateTicket(ticket.ticketId, {
        status: 'open',
        closedAt: null,
        closedById: null,
        closingNote: null,
        transcriptSent: false
    });

    // Restore the owner's access that closeTicketFlow revoked. If the
    // ticket was locked before closing, keep SendMessages denied so
    // reopening doesn't accidentally undo an unrelated lock.
    await channel.permissionOverwrites.edit(ticket.userId, {
        ViewChannel: true,
        SendMessages: ticket.locked ? false : true
    }).catch(() => {});

    await refreshTicketMessage(channel, updated);
    await logAction(channel.guild, updated, 'reopened', actor);

    await channel.send({
        embeds: [new EmbedBuilder()
            .setColor(embeds.COLORS.success)
            .setDescription(`This ticket was reopened by ${actor}.`)]
    }).catch(() => {});

    return updated;
}

async function deleteTicketFlow(channel, ticket, actor) {
    const updated = updateTicket(ticket.ticketId, {
        status: 'deleted',
        deletedAt: new Date().toISOString(),
        deletedById: actor.id
    });

    await logAction(channel.guild, updated, 'deleted', actor);

    await channel.send('This ticket will be permanently deleted in 5 seconds.').catch(() => {});
    setTimeout(() => {
        channel.delete(`Ticket ${ticket.ticketId} deleted by ${actor.tag || actor.id}`).catch(() => {});
    }, 5000);

    return updated;
}

module.exports = {
    CATEGORY_ID,
    LOG_CHANNEL_ID,
    TRANSCRIPT_CHANNEL_ID,
    MAX_OPEN_TICKETS,
    PING_COOLDOWN_MS,
    PRIORITIES,
    DEFAULT_PRIORITY,
    getPriorityConfig,
    getStaffRoleIds,
    isTicketStaff,
    getTicketByChannel,
    getOpenTicketByUser,
    countOpenTicketsByUser,
    reserveNumbers,
    releaseNumbers,
    resolveParent,
    getCategoryConfig,
    getAllTickets,
    updateTicket,
    appendEvent,
    makeTicketEmbed,
    makeTicketButtons,
    makeTicketHistoryEmbed,
    refreshTicketMessage,
    createTicket,
    logAction,
    sendTicketTranscript,
    claimTicket,
    unclaimTicket,
    pingStaffForTicket,
    setPriority,
    setLocked,
    closeTicketFlow,
    reopenTicketFlow,
    deleteTicketFlow
};