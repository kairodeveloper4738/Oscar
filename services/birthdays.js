'use strict';

const database = require('./database');

const SWEEP_MS = 10 * 60 * 1000;
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DEFAULT_MESSAGE = 'Happy birthday {user}!';

function db() {
    return database.db;
}

function validDate(day, month) {
    return Number.isInteger(day) && Number.isInteger(month) && month >= 1 && month <= 12 && day >= 1 && day <= DAYS[month - 1];
}

const isLeap = year => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

// 29 Feb is celebrated on 28 Feb in years that have no 29th.
function isBirthday(entry, year, month, day) {
    if (entry.month === 2 && entry.day === 29 && !isLeap(year)) return month === 2 && day === 28;
    return entry.month === month && entry.day === day;
}

// The date as it is on the server's clock (a fixed UTC offset in hours).
function localDate(now, offsetHours) {
    const d = new Date(now + offsetHours * 3600 * 1000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const pad = n => String(n).padStart(2, '0');
const stamp = ({ year, month, day }) => `${year}-${pad(month)}-${pad(day)}`;

function set(guildId, userId, day, month) {
    db()
        .prepare(
            'INSERT INTO birthdays (guild_id, user_id, day, month) VALUES (?, ?, ?, ?) ' +
            'ON CONFLICT(guild_id, user_id) DO UPDATE SET day = excluded.day, month = excluded.month'
        )
        .run(guildId, userId, day, month);
}

function remove(guildId, userId) {
    return db().prepare('DELETE FROM birthdays WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0;
}

function get(guildId, userId) {
    return db().prepare('SELECT * FROM birthdays WHERE guild_id = ? AND user_id = ?').get(guildId, userId) || null;
}

function getConfig(guildId) {
    return db().prepare('SELECT * FROM birthday_config WHERE guild_id = ?').get(guildId)
        || { guild_id: guildId, channel_id: null, role_id: null, message: null, utc_offset: 0 };
}

function setConfig(guildId, patch) {
    db().prepare('INSERT OR IGNORE INTO birthday_config (guild_id) VALUES (?)').run(guildId);
    for (const key of ['channel_id', 'role_id', 'message', 'utc_offset']) {
        if (key in patch) {
            db().prepare(`UPDATE birthday_config SET ${key} = ? WHERE guild_id = ?`).run(patch[key], guildId);
        }
    }
    return getConfig(guildId);
}

// Next birthdays after today, soonest first. Each row gets `in_days`.
function upcoming(guildId, now, offsetHours, limit = 10) {
    const today = localDate(now, offsetHours);
    const base = Date.UTC(today.year, today.month - 1, today.day);
    const rows = db().prepare('SELECT * FROM birthdays WHERE guild_id = ?').all(guildId);

    return rows
        .map(row => {
            let year = today.year;
            let target;
            for (let i = 0; i < 5; i++) {
                const day = row.month === 2 && row.day === 29 && !isLeap(year) ? 28 : row.day;
                target = Date.UTC(year, row.month - 1, day);
                if (target >= base) break;
                year += 1;
            }
            return { ...row, in_days: Math.round((target - base) / 86400000) };
        })
        .sort((a, b) => a.in_days - b.in_days)
        .slice(0, limit);
}

function format(template, member, guild) {
    return (template || DEFAULT_MESSAGE)
        .replaceAll('{user}', `<@${member.id}>`)
        .replaceAll('{username}', member.user?.username ?? 'member')
        .replaceAll('{server}', guild.name);
}

async function runGuild(guild, now = Date.now()) {
    const cfg = getConfig(guild.id);
    if (!cfg.channel_id && !cfg.role_id) return { announced: 0, roles: 0 };

    const today = localDate(now, cfg.utc_offset);
    const date = stamp(today);
    const rows = db().prepare('SELECT * FROM birthdays WHERE guild_id = ?').all(guild.id);
    const role = cfg.role_id ? guild.roles.cache.get(cfg.role_id) : null;
    const channel = cfg.channel_id ? guild.channels.cache.get(cfg.channel_id) : null;
    const result = { announced: 0, roles: 0 };

    for (const row of rows) {
        const today_ = isBirthday(row, today.year, today.month, today.day);
        const member = guild.members.cache.get(row.user_id) ?? (await guild.members.fetch(row.user_id).catch(() => null));
        if (!member) continue;

        if (role?.editable) {
            const has = member.roles.cache.has(role.id);
            if (today_ && !has) {
                await member.roles.add(role, 'Birthday').then(() => { result.roles += 1; }).catch(() => {});
            } else if (!today_ && has) {
                await member.roles.remove(role, 'Birthday is over').catch(() => {});
            }
        }

        if (!today_ || !channel?.send) continue;

        const done = db()
            .prepare('INSERT OR IGNORE INTO birthday_done (guild_id, user_id, date) VALUES (?, ?, ?)')
            .run(guild.id, row.user_id, date).changes;
        if (!done) continue;

        await channel
            .send({ content: format(cfg.message, member, guild), allowedMentions: { users: [member.id] } })
            .then(() => { result.announced += 1; })
            .catch(() => {});
    }

    db().prepare("DELETE FROM birthday_done WHERE date < date(?, '-7 day')").run(date);
    return result;
}

async function sweep(client, now = Date.now()) {
    for (const guild of client.guilds.cache.values()) {
        await runGuild(guild, now).catch(() => {});
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    setTimeout(() => sweep(client).catch(() => {}), 20 * 1000).unref();
    timer = setInterval(() => sweep(client).catch(() => {}), SWEEP_MS);
    timer.unref();
}

module.exports = {
    DEFAULT_MESSAGE,
    validDate,
    isBirthday,
    localDate,
    set,
    remove,
    get,
    getConfig,
    setConfig,
    upcoming,
    runGuild,
    sweep,
    start
};
