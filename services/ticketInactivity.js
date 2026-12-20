'use strict';

// TICKET INACTIVITY
//
// An open ticket with no messages for the configured time gets a warning.
// If nobody writes after the warning, it is closed with a transcript.
// Any message in the ticket cancels the warning.
//
// "Last message" comes from the channel's last message ID, which Discord
// keeps for us, so nothing is tracked per message and it survives restarts.

const { SnowflakeUtil, EmbedBuilder } = require('discord.js');

const db = require('./database');
const ticketSystem = require('../utils/ticketSystem');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

const SWEEP_MS = 15 * 60 * 1000;
const GRACE_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 3600 * 1000;
const DEFAULT_HOURS = 72;

function hoursFor(guildId) {
    const value = db.guild(guildId).ticket_inactivity_hours;
    return Number.isInteger(value) ? value : DEFAULT_HOURS;
}

function lastActivity(channel, ticket) {
    const fromMessage = channel.lastMessageId ? SnowflakeUtil.timestampFrom(channel.lastMessageId) : 0;
    const fromTicket = Date.parse(ticket.createdAt ?? '') || 0;
    return Math.max(fromMessage, fromTicket);
}

async function sweep(client, now = Date.now()) {
    let warned = 0;
    let closed = 0;

    for (const ticket of ticketSystem.getAllTickets()) {
        if (ticket.status !== 'open') continue;

        try {
            const hours = hoursFor(ticket.guildId);
            if (!hours) continue;

            const channel = client.channels.cache.get(ticket.channelId);
            if (!channel?.send) continue;

            const last = lastActivity(channel, ticket);

            if (ticket.inactivityWarnedAt) {
                // Somebody wrote after the warning: start over.
                if (last > ticket.inactivityWarnedAt + 5000) {
                    ticketSystem.updateTicket(ticket.ticketId, { inactivityWarnedAt: null });
                    continue;
                }

                if (now - ticket.inactivityWarnedAt >= GRACE_MS) {
                    await ticketSystem.closeTicketFlow(channel, ticket, client.user, 'Closed automatically after no activity.');
                    closed += 1;
                }

                continue;
            }

            if (now - last >= hours * HOUR_MS) {
                // Record the warning first so a failed send is not repeated every sweep.
                ticketSystem.updateTicket(ticket.ticketId, { inactivityWarnedAt: now });

                await channel.send({
                    content: `<@${ticket.userId}>`,
                    embeds: [new EmbedBuilder()
                        .setColor(embeds.COLORS.warning)
                        .setDescription(`There has been no activity in this ticket for ${hours} hours. It will close automatically <t:${Math.floor((now + GRACE_MS) / 1000)}:R> unless someone replies.`)],
                    allowedMentions: { users: [ticket.userId] }
                }).catch(() => {});

                warned += 1;
            }
        } catch (error) {
            log.warn(`Ticket inactivity check failed for ${ticket.ticketId}`, { error: error.message });
        }
    }

    return { warned, closed };
}

let timer = null;

function start(client) {
    if (timer) return;
    timer = setInterval(() => sweep(client).catch(() => {}), SWEEP_MS);
    timer.unref?.();
}

module.exports = { SWEEP_MS, GRACE_MS, DEFAULT_HOURS, hoursFor, lastActivity, sweep, start };
