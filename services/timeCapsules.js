'use strict';

// TIME CAPSULES
//
// A member writes a note that Oscar posts in a channel later. The note is kept
// only until it is posted. If the channel is gone, the author is told once and
// the note is kept for 30 days in case they want to move it.

const db = require('./database');
const log = require('../utils/logger');
const embeds = require('../utils/embeds');
const featureSettings = require('./featureSettings');
const memberPrefs = require('./memberPrefs');
const { parseWhen } = require('./scheduledEvents');

const FEATURE = 'time_capsules';
const TICK_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_DELAY_MS = DAY_MS;
const MAX_DELAY_MS = 731 * DAY_MS;
const MAX_LENGTH = 1500;
const DEFAULT_LIMIT = 3;
const KEEP_FAILED_MS = 30 * DAY_MS;

const limitFor = guildId => Number(featureSettings.get(guildId, FEATURE, 'limit', DEFAULT_LIMIT)) || DEFAULT_LIMIT;
const channelFor = guildId => featureSettings.get(guildId, FEATURE, 'channel_id', null);

const listFor = (guildId, userId) =>
    db.db.prepare('SELECT * FROM time_capsules WHERE guild_id=? AND user_id=? ORDER BY post_at').all(guildId, userId);

const get = id => db.db.prepare('SELECT * FROM time_capsules WHERE id=?').get(id) || null;

function cancel(id, guildId, userId) {
    return db.db.prepare('DELETE FROM time_capsules WHERE id=? AND guild_id=? AND user_id=?').run(id, guildId, userId).changes > 0;
}

/**
 * Checks and saves a capsule. `when` is a length of time ("90d", "52w") or a date
 * and time ("2027-06-01 12:00") read in the member's time zone when they set one.
 */
function create({ guildId, userId, channelId, content, when, now = Date.now() }) {
    if (!featureSettings.isEnabled(guildId, FEATURE, true)) return { ok: false, reason: 'off' };

    const text = String(content ?? '').trim();
    if (!text) return { ok: false, reason: 'empty' };
    if (text.length > MAX_LENGTH) return { ok: false, reason: 'long', max: MAX_LENGTH };

    const zone = memberPrefs.get(guildId, userId).tz;
    const offset = zone && /^[+-]\d{2}:\d{2}$/.test(zone) ? require('./scheduledEvents').parseOffset(zone) : 0;
    const postAt = parseWhen(when, offset ?? 0, now);

    if (!postAt) return { ok: false, reason: 'when' };
    if (postAt - now < MIN_DELAY_MS) return { ok: false, reason: 'soon' };
    if (postAt - now > MAX_DELAY_MS) return { ok: false, reason: 'far' };

    if (listFor(guildId, userId).length >= limitFor(guildId)) return { ok: false, reason: 'limit', max: limitFor(guildId) };

    if (require('./badWords').match(guildId, text)) return { ok: false, reason: 'filtered' };

    const id = db.db.prepare(
        'INSERT INTO time_capsules(guild_id, user_id, channel_id, content, created_at, post_at) VALUES(?,?,?,?,?,?)'
    ).run(guildId, userId, channelId, text, now, postAt).lastInsertRowid;

    return { ok: true, id: Number(id), postAt };
}

function buildPost(row, authorName) {
    const written = Math.floor(row.created_at / 1000);
    return {
        embeds: [embeds.card({
            title: 'A message from the past',
            description: `${row.content}\n\nWritten by ${authorName} on <t:${written}:D>.`
        })],
        allowedMentions: { parse: [] }
    };
}

async function post(client, row, now) {
    const guild = client.guilds.cache.get(row.guild_id);
    if (!guild) return db.db.prepare('DELETE FROM time_capsules WHERE id=?').run(row.id);

    const member = await guild.members.fetch(row.user_id).catch(() => null);
    const channel = guild.channels.cache.get(row.channel_id);
    const canSend = channel?.isTextBased?.() && channel.permissionsFor?.(guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks']);

    if (!canSend) {
        // Tell the author once, then keep the note for a while.
        if (!row.failed_at) {
            db.db.prepare('UPDATE time_capsules SET failed_at=? WHERE id=?').run(now, row.id);
            if (member && memberPrefs.allowsDm(row.guild_id, row.user_id, 'important')) {
                await member.send(`Your time capsule in ${guild.name} could not be posted because I cannot send messages in the channel you chose. I will keep it for 30 days.`).catch(() => {});
            }
        } else if (now - row.failed_at > KEEP_FAILED_MS) {
            db.db.prepare('DELETE FROM time_capsules WHERE id=?').run(row.id);
        }
        return;
    }

    const author = member ? `<@${row.user_id}>` : 'a member who has since left';
    await channel.send(buildPost(row, author));
    db.db.prepare('DELETE FROM time_capsules WHERE id=?').run(row.id);
}

async function tick(client, now = Date.now()) {
    const rows = db.db.prepare('SELECT * FROM time_capsules WHERE post_at <= ? ORDER BY post_at LIMIT 20').all(now);

    for (const row of rows) {
        try { await post(client, row, now); } catch (error) { log.warn('Could not post a time capsule', { error: error.message }); }
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    tick(client).catch(() => {});
    timer = setInterval(() => tick(client).catch(() => {}), TICK_MS);
    timer.unref?.();
}

module.exports = { FEATURE, MIN_DELAY_MS, MAX_DELAY_MS, MAX_LENGTH, DEFAULT_LIMIT, limitFor, channelFor, listFor, get, cancel, create, buildPost, tick, start };
