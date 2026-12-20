'use strict';

// Bot presence: the status shown on the profile card.
//
// Oscar connects like any normal bot, so Discord shows the standard green
// "online" dot and no device icon. The status rotates through a short list.
// Set BOT_ACTIVITY_TEXT to pin one fixed text instead. {servers} and {members}
// in a text turn into "3 servers" and "1,204 members". When DASHBOARD_URL is
// set, one more line points members and admins at the dashboard.

const { ActivityType } = require('discord.js');

const DEFAULT_STATUSES = [
    'Use /help to see what I can do',
    'Protecting {servers}',
    'For birthdays, use /birthday set',
    'Tickets, logs & community tools',
    'Keeping {members} safe'
];

const MAX_TEXT = 128;
// Discord allows five presence updates every twenty seconds. One a minute
// leaves plenty of room.
const DEFAULT_INTERVAL_S = 60;
const MIN_INTERVAL_S = 30;

const TYPES = {
    playing: ActivityType.Playing,
    watching: ActivityType.Watching,
    listening: ActivityType.Listening,
    competing: ActivityType.Competing,
    custom: ActivityType.Custom
};

const STATUSES = ['online', 'idle', 'dnd', 'invisible'];

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** The texts the bot cycles through. A fixed BOT_ACTIVITY_TEXT means a list of one. */
function statusTexts(env = process.env) {
    const fixed = String(env.BOT_ACTIVITY_TEXT || '').trim();
    if (fixed) return [fixed];

    const dashboard = String(env.DASHBOARD_URL || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    return dashboard ? [...DEFAULT_STATUSES, `Set everything up at ${dashboard}`] : DEFAULT_STATUSES;
}

function fill(text, stats = {}) {
    return text
        .replace(/\{servers\}/g, plural(stats.servers ?? 0, 'server'))
        .replace(/\{members\}/g, plural(stats.members ?? 0, 'member'))
        .trim()
        .slice(0, MAX_TEXT);
}

/**
 * The presence for one step of the rotation. `custom` is the speech-bubble
 * style status shown on the profile card.
 */
function buildPresence(env = process.env, stats = {}, step = 0) {
    const texts = statusTexts(env);
    const text = fill(texts[step % texts.length], stats);
    const type = TYPES[String(env.BOT_ACTIVITY_TYPE || 'custom').trim().toLowerCase()] ?? ActivityType.Custom;
    const requested = String(env.BOT_STATUS || 'online').trim().toLowerCase();
    const status = STATUSES.includes(requested) ? requested : 'online';

    const activity = type === ActivityType.Custom
        ? { name: 'Custom Status', type, state: text }
        : { name: text, type };

    return { activities: [activity], status };
}

function intervalSeconds(env = process.env) {
    const wanted = Number(env.BOT_ACTIVITY_INTERVAL);
    return Number.isFinite(wanted) && wanted > 0 ? Math.max(MIN_INTERVAL_S, wanted) : DEFAULT_INTERVAL_S;
}

function liveStats(client) {
    const guilds = client.guilds.cache;
    return { servers: guilds.size, members: guilds.reduce((sum, g) => sum + (g.memberCount || 0), 0) };
}

/**
 * Set the presence now and move to the next text every interval.
 * Returns a function that stops the rotation.
 */
function start(client, env = process.env) {
    let step = 0;

    const apply = () => {
        try {
            client.user.setPresence(buildPresence(env, liveStats(client), step));
            step += 1;
        } catch {
            // The next tick tries again.
        }
    };

    apply();

    if (statusTexts(env).length < 2) return () => {};

    const timer = setInterval(apply, intervalSeconds(env) * 1000);
    timer.unref?.();

    return () => clearInterval(timer);
}

module.exports = { DEFAULT_STATUSES, statusTexts, buildPresence, intervalSeconds, start };
