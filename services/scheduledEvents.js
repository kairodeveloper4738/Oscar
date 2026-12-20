'use strict';

// EVENTS
//
// Scheduled community events with RSVP buttons and reminders. Events
// live in the database, so RSVPs and reminders survive restarts.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const db = require('./database');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

const PREFIX = 'oscar_event:';
const MAX_ACTIVE_PER_GUILD = 25;
const TICK_MS = 60 * 1000;
const START_GRACE_MS = 15 * 60 * 1000;
const MAX_MENTIONS = 40;

const STATUS_LABEL = { going: 'Going', maybe: 'Maybe', no: 'Not going' };

// Time parsing

const UNIT_MS = { w: 604800000, d: 86400000, h: 3600000, m: 60000 };

/** "+05:45", "-8", "UTC+1" -> offset in minutes, or null if invalid. */
function parseOffset(input) {
    if (!input) return 0;

    const match = /^(?:utc|gmt)?\s*([+-])?(\d{1,2})(?::?(\d{2}))?$/i.exec(input.trim());
    if (!match) return null;

    const hours = Number(match[2]);
    const minutes = Number(match[3] ?? 0);
    if (hours > 14 || minutes > 59) return null;

    return (match[1] === '-' ? -1 : 1) * (hours * 60 + minutes);
}

/**
 * Accepts "YYYY-MM-DD HH:mm" (in the given UTC offset) or a duration
 * from now such as "90m", "2h", "1d12h". Returns epoch ms or null.
 */
function parseWhen(input, offsetMinutes = 0, now = Date.now()) {
    const text = (input ?? '').trim().toLowerCase();

    const relative = /^((?:\d+[wdhm])+)$/.exec(text.replace(/\s+/g, ''));
    if (relative) {
        let total = 0;
        for (const [, n, unit] of relative[1].matchAll(/(\d+)([wdhm])/g)) total += Number(n) * UNIT_MS[unit];
        return total > 0 ? now + total : null;
    }

    const absolute = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(text);
    if (!absolute) return null;

    const [, y, mo, d, h, mi] = absolute.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;

    const utc = Date.UTC(y, mo - 1, d, h, mi) - offsetMinutes * 60000;

    // Reject dates that rolled over (for example 2026-02-31).
    const check = new Date(utc + offsetMinutes * 60000);
    if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;

    return utc;
}

// Storage

function create({ guildId, channelId, title, description = null, startsAt, remindMinutes = 30, createdBy, repeatIntervalMs = 0, repeatUntil = null }, now = Date.now()) {
    if (repeatIntervalMs && (!Number.isSafeInteger(repeatIntervalMs) || repeatIntervalMs < 60000 || !Number.isFinite(repeatUntil) || repeatUntil <= startsAt)) return null;
    const active = db.db.prepare("SELECT COUNT(*) AS n FROM events WHERE guild_id=? AND status='scheduled'").get(guildId).n;
    if (active >= MAX_ACTIVE_PER_GUILD) return null;

    return db.db.prepare(
        'INSERT INTO events(guild_id, channel_id, title, description, starts_at, remind_minutes, created_by, created_at, repeat_interval_ms, repeat_until) VALUES(?,?,?,?,?,?,?,?,?,?)'
    ).run(guildId, channelId, title, description, startsAt, remindMinutes, createdBy, now, repeatIntervalMs, repeatIntervalMs ? repeatUntil : null).lastInsertRowid;
}

const get = id => db.db.prepare('SELECT * FROM events WHERE id=?').get(id) || null;
const getForGuild = (guildId, id) => db.db.prepare('SELECT * FROM events WHERE id=? AND guild_id=?').get(id, guildId) || null;
const setMessage = (id, messageId) => db.db.prepare('UPDATE events SET message_id=? WHERE id=?').run(messageId, id);

const upcoming = guildId => db.db.prepare(
    "SELECT * FROM events WHERE guild_id=? AND status='scheduled' ORDER BY starts_at LIMIT 25"
).all(guildId);

function cancel(id) {
    return db.db.prepare("UPDATE events SET status='cancelled' WHERE id=? AND status='scheduled'").run(id).changes > 0;
}

function rsvp(eventId, userId, status) {
    if (!STATUS_LABEL[status]) throw new Error('Invalid RSVP');

    const current = db.db.prepare('SELECT status FROM event_rsvps WHERE event_id=? AND user_id=?').get(eventId, userId);

    // Pressing the same button again withdraws the response.
    if (current?.status === status) {
        db.db.prepare('DELETE FROM event_rsvps WHERE event_id=? AND user_id=?').run(eventId, userId);
        return null;
    }

    db.db.prepare(
        'INSERT INTO event_rsvps(event_id, user_id, status) VALUES(?,?,?) ON CONFLICT(event_id, user_id) DO UPDATE SET status=excluded.status'
    ).run(eventId, userId, status);

    return status;
}

function counts(eventId) {
    const out = { going: 0, maybe: 0, no: 0 };
    for (const row of db.db.prepare('SELECT status, COUNT(*) AS n FROM event_rsvps WHERE event_id=? GROUP BY status').all(eventId)) {
        out[row.status] = row.n;
    }
    return out;
}

const participants = (eventId, status) =>
    db.db.prepare('SELECT user_id FROM event_rsvps WHERE event_id=? AND status=?').all(eventId, status).map(r => r.user_id);

// Rendering

function buildMessage(event) {
    const c = counts(event.id);
    const ts = Math.floor(event.starts_at / 1000);
    const closed = event.status !== 'scheduled';

    const embed = embeds.card({
        title: event.title,
        description: [
            event.description,
            event.status === 'cancelled' ? '**This event was cancelled.**' : null,
            event.status === 'started' ? '**This event has started.**' : null,
            event.repeat_interval_ms ? `Repeats ${event.repeat_interval_ms === 86400000 ? 'daily' : event.repeat_interval_ms === 604800000 ? 'weekly' : 'on schedule'} until <t:${Math.floor(event.repeat_until / 1000)}:D>.` : null,
            `Event #${event.id}`
        ].filter(Boolean).join('\n\n'),
        fields: [
            { name: 'Starts', value: `<t:${ts}:F>\n<t:${ts}:R>`, inline: false },
            { name: 'Going', value: String(c.going), inline: true },
            { name: 'Maybe', value: String(c.maybe), inline: true },
            { name: 'Not going', value: String(c.no), inline: true }
        ]
    });

    const row = new ActionRowBuilder().addComponents(
        ...Object.entries(STATUS_LABEL).map(([key, label]) =>
            new ButtonBuilder()
                .setCustomId(`${PREFIX}${event.id}:${key}`)
                .setLabel(label)
                .setStyle(key === 'going' ? ButtonStyle.Success : key === 'no' ? ButtonStyle.Danger : ButtonStyle.Secondary)
                .setDisabled(closed)
        )
    );

    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

async function publish(channel, event) {
    const sent = await channel.send(buildMessage(event));
    setMessage(event.id, sent.id);
    return sent;
}

async function refreshMessage(client, event) {
    if (!event.message_id) return;

    const channel = client.channels.cache.get(event.channel_id) ?? await client.channels.fetch(event.channel_id).catch(() => null);
    const message = await channel?.messages?.fetch(event.message_id).catch(() => null);
    await message?.edit(buildMessage(event)).catch(() => {});
}

// Buttons

async function handleButton(interaction) {
    const [, rawId, status] = interaction.customId.split(':');
    const event = getForGuild(interaction.guildId, Number(rawId));

    if (!event) {
        return interaction.reply({ content: 'This event no longer exists.', flags: MessageFlags.Ephemeral });
    }

    if (event.status !== 'scheduled') {
        return interaction.reply({ content: 'This event is closed.', flags: MessageFlags.Ephemeral });
    }

    const result = rsvp(event.id, interaction.user.id, status);

    await interaction.update(buildMessage(event));

    if (result === null) {
        await interaction.followUp({ content: 'Your response was removed.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
}

// Reminders and start notices

async function tick(client, now = Date.now()) {
    const due = db.db.prepare("SELECT * FROM events WHERE status='scheduled' AND starts_at - remind_minutes * 60000 <= ?").all(now);

    for (const event of due) {
        try {
            const channel = client.channels.cache.get(event.channel_id) ?? await client.channels.fetch(event.channel_id).catch(() => null);

            if (!channel) {
                cancel(event.id);
                continue;
            }

            const going = participants(event.id, 'going');
            const ts = Math.floor(event.starts_at / 1000);

            if (event.starts_at <= now) {
                // Only announce if we are not hopelessly late (bot was offline).
                if (now - event.starts_at <= START_GRACE_MS) {
                    await channel.send({
                        content: `${event.title} is starting now.${going.length ? ` ${going.slice(0, MAX_MENTIONS).map(id => `<@${id}>`).join(' ')}` : ''}`,
                        allowedMentions: { users: going.slice(0, MAX_MENTIONS) }
                    }).catch(() => {});
                }

                db.db.prepare("UPDATE events SET status='started', reminded=1 WHERE id=?").run(event.id);
                await refreshMessage(client, get(event.id));

                // Recurrence creates a new, independent RSVP event. If the bot
                // was offline across one or more occurrences, skip missed dates
                // and schedule the next future occurrence rather than spamming.
                if (event.repeat_interval_ms > 0 && event.repeat_until) {
                    let nextStart = event.starts_at + event.repeat_interval_ms;
                    while (nextStart <= now && nextStart <= event.repeat_until) nextStart += event.repeat_interval_ms;
                    if (nextStart <= event.repeat_until) {
                        const nextId = create({
                            guildId: event.guild_id,
                            channelId: event.channel_id,
                            title: event.title,
                            description: event.description,
                            startsAt: nextStart,
                            remindMinutes: event.remind_minutes,
                            createdBy: event.created_by,
                            repeatIntervalMs: event.repeat_interval_ms,
                            repeatUntil: event.repeat_until
                        }, now);
                        if (nextId) {
                            try {
                                await publish(channel, get(nextId));
                            } catch (error) {
                                cancel(nextId);
                                log.warn(`Could not publish recurring event ${nextId}`, { error: error.message });
                            }
                        }
                    }
                }
                continue;
            }

            if (!event.reminded) {
                await channel.send({
                    content: `Reminder: ${event.title} starts <t:${ts}:R>.${going.length ? ` ${going.slice(0, MAX_MENTIONS).map(id => `<@${id}>`).join(' ')}` : ''}`,
                    allowedMentions: { users: going.slice(0, MAX_MENTIONS) }
                }).catch(() => {});

                db.db.prepare('UPDATE events SET reminded=1 WHERE id=?').run(event.id);
            }
        } catch (error) {
            log.warn(`Event tick failed for event ${event.id}`, { error: error.message });
        }
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    tick(client).catch(() => {});
    timer = setInterval(() => tick(client).catch(() => {}), TICK_MS);
    timer.unref?.();
}

module.exports = {
    PREFIX, MAX_ACTIVE_PER_GUILD, STATUS_LABEL,
    parseOffset, parseWhen, create, get, getForGuild, upcoming, cancel, rsvp, counts, participants,
    buildMessage, publish, refreshMessage, handleButton, tick, start
};
