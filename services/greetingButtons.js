'use strict';

// BUTTONS ON THE WELCOME AND GOODBYE CARDS
//
//   Profile      opens the member's Discord profile (a plain link)
//   Moderation   their warnings, cases and earlier departures
//   Invites      who invited them and who they have invited
//
// Moderation and Invites answer only to the person who clicked, and only
// for staff. The member's ID is in the button, so the buttons keep
// working after a restart.

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    PermissionFlagsBits
} = require('discord.js');

const db = require('./database');
const departures = require('./departures');
const invites = require('./invites');
const embeds = require('../utils/embeds');
const emojis = require('../safety/src/utils/emojis');
const { canManage } = require('../utils/permissions');

const PREFIX = 'oscar_greet:';
const LIST_LIMIT = 8;

const unix = ms => Math.floor(ms / 1000);
const ago = ms => `<t:${unix(ms)}:R>`;

function button(label, emojiName) {
    const made = new ButtonBuilder().setLabel(label);
    const emoji = emojis.resolve(emojiName);

    if (emoji) {
        made.setEmoji({ id: emoji.id, name: emoji.name, animated: Boolean(emoji.animated) });
    }

    return made;
}

/**
 * The row under a card. `invites: false` leaves the Invites button
 * off (bots do not have an invite trail).
 */
function row(userId, { invites: withInvites = true } = {}) {
    const buttons = [
        button('Profile', 'g_card')
            .setStyle(ButtonStyle.Link)
            .setURL(`https://discord.com/users/${userId}`),

        button('Moderation', 'g_history')
            .setStyle(ButtonStyle.Secondary)
            .setCustomId(`${PREFIX}history:${userId}`)
    ];

    if (withInvites) {
        buttons.push(
            button('Invites', 'g_invite')
                .setStyle(ButtonStyle.Secondary)
                .setCustomId(`${PREFIX}invites:${userId}`)
        );
    }

    return new ActionRowBuilder().addComponents(buttons);
}

// Moderation view

function caseLine(entry) {
    const reason = entry.reason ? ` · ${String(entry.reason).slice(0, 80)}` : '';

    return `#${entry.id} **${entry.action}** by <@${entry.moderator_id}> ${ago(entry.created_at * 1000)}${reason}`;
}

function historyView(guild, userId) {
    const cases = db.cases(guild.id, userId, LIST_LIMIT);
    const warnings = db.warnings(guild.id, userId);
    const notes = db.getNotes(guild.id, userId);
    const left = departures.previousDepartures(guild.id, userId, LIST_LIMIT);

    const fields = [
        {
            name: 'Summary',
            value: [
                `${warnings.length} active warning${warnings.length === 1 ? '' : 's'}`,
                `${cases.length} case${cases.length === 1 ? '' : 's'} on record`,
                `${notes.length} staff note${notes.length === 1 ? '' : 's'}`
            ].join('\n'),
            inline: false
        }
    ];

    if (cases.length) {
        fields.push({ name: 'Latest cases', value: cases.map(caseLine).join('\n').slice(0, 1024) });
    }

    if (left.length) {
        fields.push({
            name: 'Earlier departures',
            value: left
                .map(entry => `${departures.labelFor(entry)} ${ago(entry.left_at)}`)
                .join('\n')
                .slice(0, 1024)
        });
    }

    return embeds.card({
        title: 'Moderation history',
        description: `<@${userId}> · \`${userId}\``,
        color: embeds.COLORS.neutral,
        fields
    });
}

// Invite view

function inviteView(guild, userId) {
    const join = departures.joinOf(guild.id, userId) ?? invites.inviterOf(guild.id, userId);
    const inviterId = join?.inviter_id ?? null;
    const code = join?.code ?? null;
    const fields = [];

    if (join?.source === 'vanity') {
        fields.push({ name: 'Came in through', value: 'The server\'s custom invite link' });
    } else if (inviterId) {
        const theirs = invites.stats(guild.id, inviterId);
        const lines = [`<@${inviterId}> · \`${inviterId}\``];

        if (code) {
            const used = invites.codeStats(guild.id, code);

            lines.push(`Code \`${code}\`${used ? ` · brought in ${used.joins} member${used.joins === 1 ? '' : 's'}` : ''}`);
        }

        lines.push(`${theirs.joins} joined through them · ${theirs.active} still here`);

        fields.push({ name: 'Invited by', value: lines.join('\n') });
    } else {
        fields.push({ name: 'Invited by', value: 'Not recorded' });
    }

    const own = invites.stats(guild.id, userId);

    if (own.joins) {
        const people = invites.history(guild.id, userId, LIST_LIMIT)
            .map(entry => `<@${entry.user_id}> ${entry.left_at ? `left ${ago(entry.left_at)}` : 'still here'}`)
            .join('\n');

        fields.push({
            name: `People they invited (${own.joins})`,
            value: `${own.active} still here · ${own.left} left\n${people}`.slice(0, 1024)
        });
    } else {
        fields.push({ name: 'People they invited', value: 'Nobody yet' });
    }

    return embeds.card({
        title: 'Invite details',
        description: `<@${userId}> · \`${userId}\``,
        color: embeds.COLORS.neutral,
        fields
    });
}

// Clicks

async function handle(interaction) {
    const [, action, userId] = interaction.customId.split(':');

    if (!interaction.inGuild() || !userId) {
        return;
    }

    if (!canManage(interaction.member, PermissionFlagsBits.ModerateMembers)) {
        return interaction.reply({
            content: 'Only staff can open this.',
            flags: MessageFlags.Ephemeral
        });
    }

    const view = action === 'history'
        ? historyView(interaction.guild, userId)
        : action === 'invites'
            ? inviteView(interaction.guild, userId)
            : null;

    if (!view) {
        return;
    }

    return interaction.reply({
        embeds: [view],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
    });
}

module.exports = { PREFIX, row, handle, historyView, inviteView };
