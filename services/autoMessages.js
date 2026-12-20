'use strict';

// AUTO MESSAGES
//
// Messages Oscar posts by itself. A server picks when:
//   - every so often: every N minutes, hours or days, starting at a time it chooses
//   - at set times: one or more times of the day, on the days it picks, in its own timezone
// A message can wait until a channel is active (members have to talk first) and
// can rotate through several texts. Everything is stored, so a restart changes nothing.

const { ChannelType, PermissionFlagsBits } = require('discord.js');

const database = require('./database');
const log = require('../utils/logger');

const { db } = database;

const MAX_PER_GUILD = 25;
const MAX_TEXTS = 10;
const MAX_TEXT = 1900;
const MAX_NAME = 40;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 60 * 24 * 30;
const MAX_TIMES = 6;
const MAX_MIN_MESSAGES = 1000;
const TICK_MS = 20 * 1000;
// A daily message that could not be sent for this long is skipped, not sent late.
const DAILY_GRACE_MS = 60 * 60 * 1000;
const RECHECK_MS = 30 * 1000;
const MODES = ['interval', 'daily'];
const ORDERS = ['in-order', 'random'];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SNOWFLAKE = /^\d{17,20}$/;
const HEX = /^#?[0-9a-fA-F]{6}$/;

db.exec(`
CREATE TABLE IF NOT EXISTS auto_messages(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    mode TEXT NOT NULL DEFAULT 'interval',
    interval_minutes INTEGER NOT NULL DEFAULT 60,
    start_at INTEGER,
    times TEXT NOT NULL DEFAULT '[]',
    weekdays TEXT NOT NULL DEFAULT '[]',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    min_messages INTEGER NOT NULL DEFAULT 0,
    messages TEXT NOT NULL DEFAULT '[]',
    msg_order TEXT NOT NULL DEFAULT 'in-order',
    use_embed INTEGER NOT NULL DEFAULT 0,
    embed_title TEXT,
    embed_color TEXT,
    delete_previous INTEGER NOT NULL DEFAULT 0,
    next_index INTEGER NOT NULL DEFAULT 0,
    next_run_at INTEGER,
    last_sent_at INTEGER,
    last_message_id TEXT,
    sent_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auto_messages_due ON auto_messages(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_auto_messages_guild ON auto_messages(guild_id);
`);

// ---------------------------------------------------------------- time

function validTimezone(zone) {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

const formatters = new Map();

function partsIn(ms, zone) {
    let f = formatters.get(zone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
            timeZone: zone, hourCycle: 'h23',
            year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
        });
        formatters.set(zone, f);
    }

    const out = {};
    for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = Number(p.value);
    return out;
}

/** How far the zone is ahead of UTC at this moment, in milliseconds. */
function offsetAt(ms, zone) {
    const p = partsIn(ms, zone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The moment a wall clock time happens in a zone. Handles daylight saving changes. */
function zonedTime(year, month, day, hour, minute, zone) {
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    let utc = guess - offsetAt(guess, zone);
    utc = guess - offsetAt(utc, zone);
    return utc;
}

/** The first moment after `after` that matches one of the times on one of the weekdays. Null if none. */
function nextDaily(after, { times, weekdays, timezone }) {
    const zone = validTimezone(timezone) ? timezone : 'UTC';
    const days = weekdays?.length ? new Set(weekdays) : null;
    const sorted = [...times].sort();
    if (!sorted.length) return null;

    const today = partsIn(after, zone);

    for (let ahead = 0; ahead <= 8; ahead++) {
        const date = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
        if (days && !days.has(date.getUTCDay())) continue;

        for (const time of sorted) {
            const [hour, minute] = time.split(':').map(Number);
            const at = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, zone);
            if (at > after) return at;
        }
    }

    return null;
}

/** When an every-so-often message should run next. */
function nextInterval(after, { intervalMinutes, startAt }) {
    const step = intervalMinutes * 60000;
    if (startAt && startAt > after) return startAt;
    if (startAt) return startAt + Math.ceil((after + 1 - startAt) / step) * step;
    return after + step;
}

function computeNext(row, after = Date.now()) {
    return row.mode === 'daily'
        ? nextDaily(after, row)
        : nextInterval(after, row);
}

// ---------------------------------------------------------------- rows

function parseJson(text, fallback) {
    try {
        const value = JSON.parse(text);
        return Array.isArray(value) ? value : fallback;
    } catch {
        return fallback;
    }
}

function fromRow(row) {
    if (!row) return null;

    return {
        id: row.id,
        guildId: row.guild_id,
        name: row.name,
        channelId: row.channel_id,
        enabled: !!row.enabled,
        mode: row.mode,
        intervalMinutes: row.interval_minutes,
        startAt: row.start_at || null,
        times: parseJson(row.times, []),
        weekdays: parseJson(row.weekdays, []),
        timezone: row.timezone,
        minMessages: row.min_messages,
        messages: parseJson(row.messages, []),
        order: row.msg_order,
        useEmbed: !!row.use_embed,
        embedTitle: row.embed_title || '',
        embedColor: row.embed_color || '#D4AF37',
        deletePrevious: !!row.delete_previous,
        nextRunAt: row.next_run_at || null,
        lastSentAt: row.last_sent_at || null,
        sentCount: row.sent_count
    };
}

const rawGet = (guildId, id) => db.prepare('SELECT * FROM auto_messages WHERE guild_id=? AND id=?').get(guildId, id) || null;
const get = (guildId, id) => fromRow(rawGet(guildId, id));
const list = guildId => db.prepare('SELECT * FROM auto_messages WHERE guild_id=? ORDER BY id').all(guildId).map(fromRow);
const count = guildId => db.prepare('SELECT COUNT(*) AS n FROM auto_messages WHERE guild_id=?').get(guildId).n;

// ---------------------------------------------------------------- checking

/**
 * Checks what the dashboard sent and returns the clean values, or { errors }.
 * `guild` is used to check the channel; leave it out in tests that do not need it.
 */
function validate(input = {}, guild = null) {
    const errors = [];
    const out = {};

    const name = String(input.name ?? '').trim();
    if (!name) errors.push('Give the message a name so you can find it later.');
    else if (name.length > MAX_NAME) errors.push(`The name can be at most ${MAX_NAME} characters.`);
    out.name = name;

    const channelId = String(input.channelId ?? '').trim();
    if (!SNOWFLAKE.test(channelId)) errors.push('Pick the channel to post in.');
    else if (guild) {
        const channel = guild.channels?.cache?.get(channelId);
        if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) errors.push('Pick a text channel from this server.');
    }
    out.channelId = channelId;

    out.enabled = input.enabled === undefined ? true : !!input.enabled;

    out.mode = String(input.mode ?? 'interval');
    if (!MODES.includes(out.mode)) errors.push('Choose how often the message is posted.');

    const minutes = Number(input.intervalMinutes);
    if (out.mode === 'interval') {
        if (!Number.isInteger(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
            errors.push(`The time between messages must be from ${MIN_INTERVAL_MINUTES} minutes to 30 days.`);
        }
    }
    out.intervalMinutes = Number.isInteger(minutes) && minutes > 0 ? Math.min(minutes, MAX_INTERVAL_MINUTES) : 60;

    const startAt = input.startAt === null || input.startAt === undefined || input.startAt === '' ? null : Number(input.startAt);
    if (startAt !== null && (!Number.isFinite(startAt) || startAt < 0 || startAt > Date.now() + 366 * 24 * 3600 * 1000)) {
        errors.push('Pick a start time within the next year.');
    }
    out.startAt = startAt !== null && Number.isFinite(startAt) ? Math.floor(startAt) : null;

    out.timezone = String(input.timezone || 'UTC').trim();
    if (!validTimezone(out.timezone)) errors.push('That timezone is not valid. Pick one from the list.');

    const times = [...new Set((Array.isArray(input.times) ? input.times : []).map(t => String(t).trim()))];
    if (times.some(t => !HHMM.test(t))) errors.push('Times must look like 18:30.');
    if (times.length > MAX_TIMES) errors.push(`Choose at most ${MAX_TIMES} times a day.`);
    if (out.mode === 'daily' && !times.length) errors.push('Add at least one time of day.');
    out.times = times.filter(t => HHMM.test(t)).slice(0, MAX_TIMES).sort();

    const weekdays = [...new Set((Array.isArray(input.weekdays) ? input.weekdays : []).map(Number))];
    if (weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6)) errors.push('Pick days of the week from Sunday to Saturday.');
    out.weekdays = weekdays.filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();

    const minMessages = Number(input.minMessages ?? 0);
    if (!Number.isInteger(minMessages) || minMessages < 0 || minMessages > MAX_MIN_MESSAGES) {
        errors.push(`Messages needed first must be from 0 to ${MAX_MIN_MESSAGES}.`);
    }
    out.minMessages = Number.isInteger(minMessages) ? Math.min(Math.max(minMessages, 0), MAX_MIN_MESSAGES) : 0;

    const messages = (Array.isArray(input.messages) ? input.messages : []).map(m => String(m ?? '').trim()).filter(Boolean);
    if (!messages.length) errors.push('Write at least one message.');
    if (messages.length > MAX_TEXTS) errors.push(`Use at most ${MAX_TEXTS} different messages.`);
    if (messages.some(m => m.length > MAX_TEXT)) errors.push(`Each message can be at most ${MAX_TEXT} characters.`);
    out.messages = messages.slice(0, MAX_TEXTS);

    out.order = ORDERS.includes(input.order) ? input.order : 'in-order';
    out.useEmbed = !!input.useEmbed;
    out.embedTitle = String(input.embedTitle ?? '').trim().slice(0, 256);

    const color = String(input.embedColor ?? '#D4AF37').trim();
    if (out.useEmbed && !HEX.test(color)) errors.push('Pick a colour like #D4AF37.');
    out.embedColor = HEX.test(color) ? `#${color.replace('#', '').toUpperCase()}` : '#D4AF37';

    out.deletePrevious = !!input.deletePrevious;

    return errors.length ? { errors } : { value: out };
}

// ---------------------------------------------------------------- writing

function create(guildId, input, { guild = null, now = Date.now() } = {}) {
    const checked = validate(input, guild);
    if (checked.errors) return checked;
    if (count(guildId) >= MAX_PER_GUILD) return { errors: [`A server can have up to ${MAX_PER_GUILD} auto messages.`] };

    const v = checked.value;
    const next = input.postNow ? now : computeNext(v, now);

    const info = db.prepare(
        `INSERT INTO auto_messages(guild_id, name, channel_id, enabled, mode, interval_minutes, start_at, times, weekdays, timezone,
            min_messages, messages, msg_order, use_embed, embed_title, embed_color, delete_previous, next_run_at, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(guildId, v.name, v.channelId, v.enabled ? 1 : 0, v.mode, v.intervalMinutes, v.startAt, JSON.stringify(v.times), JSON.stringify(v.weekdays),
        v.timezone, v.minMessages, JSON.stringify(v.messages), v.order, v.useEmbed ? 1 : 0, v.embedTitle || null, v.embedColor, v.deletePrevious ? 1 : 0, next, now);

    return { message: get(guildId, Number(info.lastInsertRowid)) };
}

function update(guildId, id, input, { guild = null, now = Date.now() } = {}) {
    const existing = rawGet(guildId, id);
    if (!existing) return { errors: ['That auto message no longer exists.'] };

    const checked = validate(input, guild);
    if (checked.errors) return checked;

    const v = checked.value;
    const schedule = fromRow(existing);
    const scheduleChanged = schedule.mode !== v.mode || schedule.intervalMinutes !== v.intervalMinutes || schedule.startAt !== v.startAt ||
        schedule.timezone !== v.timezone || JSON.stringify(schedule.times) !== JSON.stringify(v.times) ||
        JSON.stringify(schedule.weekdays) !== JSON.stringify(v.weekdays) || schedule.enabled !== v.enabled;
    const next = input.postNow ? now : (scheduleChanged || !existing.next_run_at ? computeNext(v, now) : existing.next_run_at);

    db.prepare(
        `UPDATE auto_messages SET name=?, channel_id=?, enabled=?, mode=?, interval_minutes=?, start_at=?, times=?, weekdays=?, timezone=?,
            min_messages=?, messages=?, msg_order=?, use_embed=?, embed_title=?, embed_color=?, delete_previous=?, next_run_at=?, next_index=0
         WHERE guild_id=? AND id=?`
    ).run(v.name, v.channelId, v.enabled ? 1 : 0, v.mode, v.intervalMinutes, v.startAt, JSON.stringify(v.times), JSON.stringify(v.weekdays), v.timezone,
        v.minMessages, JSON.stringify(v.messages), v.order, v.useEmbed ? 1 : 0, v.embedTitle || null, v.embedColor, v.deletePrevious ? 1 : 0, next, guildId, id);

    return { message: get(guildId, id) };
}

function setEnabled(guildId, id, on, now = Date.now()) {
    const row = get(guildId, id);
    if (!row) return false;
    db.prepare('UPDATE auto_messages SET enabled=?, next_run_at=? WHERE guild_id=? AND id=?')
        .run(on ? 1 : 0, on ? computeNext(row, now) : row.nextRunAt, guildId, id);
    return true;
}

const remove = (guildId, id) => db.prepare('DELETE FROM auto_messages WHERE guild_id=? AND id=?').run(guildId, id).changes > 0;

// ---------------------------------------------------------------- activity

// Member messages in a channel since Oscar last posted there. Kept in memory:
// after a restart the count starts again, which only makes a message wait a little longer.
const activity = new Map();
const activityKey = (guildId, channelId) => `${guildId}:${channelId}`;

function noteMessage(message) {
    if (!message?.guild || message.author?.bot) return;
    const key = activityKey(message.guild.id, message.channel.id);
    activity.set(key, (activity.get(key) || 0) + 1);
    if (activity.size > 20000) activity.clear();
}

const activityIn = (guildId, channelId) => activity.get(activityKey(guildId, channelId)) || 0;

// ---------------------------------------------------------------- posting

function fill(text, guild, channel) {
    return String(text)
        .replaceAll('{server}', guild.name ?? 'this server')
        .replaceAll('{membercount}', String(guild.memberCount ?? ''))
        .replaceAll('{channel}', `<#${channel.id}>`);
}

function pickText(row) {
    const texts = row.messages;
    if (!texts.length) return { text: '', index: 0 };
    if (row.order === 'random') {
        const index = Math.floor(Math.random() * texts.length);
        return { text: texts[index], index };
    }
    const index = row.nextIndex % texts.length;
    return { text: texts[index], index };
}

/** Sends one auto message. Returns { ok, error }. Does not touch the schedule. */
async function send(client, row) {
    const guild = client.guilds.cache.get(row.guildId);
    if (!guild) return { ok: false, error: 'Oscar is not in that server.' };

    const channel = guild.channels.cache.get(row.channelId);
    if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        return { ok: false, error: 'The channel no longer exists.' };
    }

    const mine = channel.permissionsFor?.(guild.members.me);
    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, ...(row.useEmbed ? [PermissionFlagsBits.EmbedLinks] : [])];
    if (mine && !mine.has(need)) return { ok: false, error: 'Oscar cannot send messages in that channel.' };

    const stored = rawGet(row.guildId, row.id);
    const { text, index } = pickText({ ...row, nextIndex: stored?.next_index || 0 });
    const body = fill(text, guild, channel);

    if (row.deletePrevious && stored?.last_message_id) {
        await channel.messages.delete(stored.last_message_id).catch(() => {});
    }

    const payload = { allowedMentions: { parse: ['users', 'roles', 'everyone'] } };
    if (row.useEmbed) {
        payload.embeds = [{
            ...(row.embedTitle ? { title: fill(row.embedTitle, guild, channel).slice(0, 256) } : {}),
            description: body,
            color: parseInt(String(row.embedColor).replace('#', ''), 16) || 0xD4AF37
        }];
    } else {
        payload.content = body;
    }

    const sent = await channel.send(payload);
    activity.set(activityKey(row.guildId, row.channelId), 0);

    db.prepare('UPDATE auto_messages SET last_sent_at=?, last_message_id=?, sent_count=sent_count+1, next_index=? WHERE guild_id=? AND id=?')
        .run(Date.now(), sent.id, (index + 1) % Math.max(row.messages.length, 1), row.guildId, row.id);

    return { ok: true, messageId: sent.id };
}

/** Sends now, for the Post now button. The schedule is left as it is. */
async function postNow(client, guildId, id) {
    const row = get(guildId, id);
    if (!row) return { ok: false, error: 'That auto message no longer exists.' };

    try {
        return await send(client, row);
    } catch (error) {
        log.warn(`Auto message ${id} could not be posted`, { error: error.message });
        return { ok: false, error: 'Discord would not let Oscar post it. Check the channel permissions.' };
    }
}

/** Runs everything that is due. Exported so tests can call it with a fake clock. */
async function tick(client, now = Date.now()) {
    const due = db.prepare('SELECT * FROM auto_messages WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=? ORDER BY next_run_at LIMIT 50').all(now).map(fromRow);
    let posted = 0;

    for (const row of due) {
        // A daily message that is long overdue is skipped to its next time.
        if (row.mode === 'daily' && now - row.nextRunAt > DAILY_GRACE_MS) {
            db.prepare('UPDATE auto_messages SET next_run_at=? WHERE id=?').run(computeNext(row, now), row.id);
            continue;
        }

        // Wait for members to talk first. Looked at again soon, not on the next full interval.
        if (row.minMessages > 0 && activityIn(row.guildId, row.channelId) < row.minMessages) {
            db.prepare('UPDATE auto_messages SET next_run_at=? WHERE id=?').run(now + RECHECK_MS, row.id);
            continue;
        }

        try {
            const result = await send(client, row);
            if (result.ok) posted++;
            else log.warn(`Auto message ${row.id} skipped: ${result.error}`);
        } catch (error) {
            log.warn(`Auto message ${row.id} failed`, { error: error.message });
        }

        // Always move forward, so a broken channel cannot make Oscar retry every few seconds.
        db.prepare('UPDATE auto_messages SET next_run_at=? WHERE id=?').run(computeNext(row, now), row.id);
    }

    return posted;
}

let timer = null;

function start(client) {
    if (timer) return;
    timer = setInterval(() => tick(client).catch(error => log.warn('Auto message check failed', { error: error.message })), TICK_MS);
    timer.unref?.();
}

function stop() {
    clearInterval(timer);
    timer = null;
}

module.exports = {
    MAX_PER_GUILD, MAX_TEXTS, MAX_TEXT, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES, MAX_TIMES, MODES,
    validTimezone, nextDaily, nextInterval, computeNext,
    validate, list, get, count, create, update, setEnabled, remove,
    noteMessage, activityIn, postNow, tick, start, stop
};
