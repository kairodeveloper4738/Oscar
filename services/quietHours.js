'use strict';

// QUIET HOURS
//
// A member picks a time of day when they do not want to be pinged. Oscar never
// blocks or deletes anything. When someone mentions them during that time, a small
// note says when they are back. A member who is AFK as well gets one combined note.

const prefs = require('./memberPrefs');
const featureSettings = require('./featureSettings');

const FEATURE = 'quiet_hours';
const DAY = 1440;

/** Minutes after midnight, right now, in the member's own time zone. */
function localMinutes(tz, now = Date.now()) {
    const offset = /^[+-]\d{2}:\d{2}$/.exec(tz ?? '');

    if (offset || !tz) {
        const sign = tz?.startsWith('-') ? -1 : 1;
        const shift = offset ? sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6))) : 0;
        const utc = Math.floor(now / 60000) % DAY;
        return (((utc + shift) % DAY) + DAY) % DAY;
    }

    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const hour = Number(parts.find(p => p.type === 'hour').value);
    const minute = Number(parts.find(p => p.type === 'minute').value);
    return hour * 60 + minute;
}

function isQuiet(p, now = Date.now()) {
    if (p.quiet_start === null || p.quiet_end === null || p.quiet_start === p.quiet_end) return false;

    const cur = localMinutes(p.tz, now);
    return p.quiet_start < p.quiet_end
        ? cur >= p.quiet_start && cur < p.quiet_end
        : cur >= p.quiet_start || cur < p.quiet_end;
}

/** When the quiet time ends, as a timestamp. */
function endsAt(p, now = Date.now()) {
    const cur = localMinutes(p.tz, now);
    const wait = (p.quiet_end - cur + DAY) % DAY || DAY;
    return now - (now % 60000) + wait * 60000;
}

/** The note to show when this member is mentioned, or null when there is nothing to say. */
function noteFor(guildId, userId, now = Date.now()) {
    if (!featureSettings.isEnabled(guildId, FEATURE, true)) return null;

    const p = prefs.get(guildId, userId);
    if (!isQuiet(p, now)) return null;

    return { endsAt: endsAt(p, now) };
}

const stamp = ms => `<t:${Math.floor(ms / 1000)}:t>`;

module.exports = { FEATURE, localMinutes, isQuiet, endsAt, noteFor, stamp };
