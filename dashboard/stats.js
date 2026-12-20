'use strict';

// The numbers behind the dashboard overview. Everything here is read from what
// Oscar has recorded or from Discord itself. Nothing is estimated, and a
// number that is not available is left out instead of invented.

const DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function dayKey(time) {
    return new Date(time).toISOString().slice(0, 10);
}

function lastDays() {
    const today = Date.now();
    return Array.from({ length: DAYS }, (_, i) => {
        const time = today - (DAYS - 1 - i) * DAY_MS;
        const key = dayKey(time);
        const label = new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
        return { key, label };
    });
}

// Fills in zeros for days with nothing recorded, so every chart has the same days.
function fill(days, rows) {
    const byDay = new Map(rows.map(row => [row.day, Number(row.n)]));
    return days.map(({ key }) => byDay.get(key) || 0);
}

function safe(read, fallback) {
    try { return read(); } catch { return fallback; }
}

function overview({ client, db, guild, config, modules, labelFor }) {
    const raw = db.db;
    const id = guild.id;
    const days = lastDays();
    const sinceMs = Date.now() - DAYS * DAY_MS;
    const sinceSeconds = Math.floor(sinceMs / 1000);
    const sinceDay = days[0].key;

    const query = (sql, ...params) => safe(() => raw.prepare(sql).all(...params), []);

    const joins = query(`SELECT date(joined_at / 1000, 'unixepoch') AS day, COUNT(*) AS n
        FROM member_joins WHERE guild_id = ? AND joined_at >= ? GROUP BY day`, id, sinceMs);
    const leaves = query(`SELECT date(left_at / 1000, 'unixepoch') AS day, COUNT(*) AS n
        FROM member_departures WHERE guild_id = ? AND left_at >= ? GROUP BY day`, id, sinceMs);
    const messages = query(`SELECT date AS day, SUM(message_count) AS n
        FROM message_activity_daily WHERE guild_id = ? AND date >= ? GROUP BY date`, id, sinceDay);
    const cases = query(`SELECT date(created_at, 'unixepoch') AS day, COUNT(*) AS n
        FROM mod_cases WHERE guild_id = ? AND created_at >= ? GROUP BY day`, id, sinceSeconds);

    const commands = query(`SELECT command AS name, uses FROM command_usage
        WHERE guild_id = ? ORDER BY uses DESC, command LIMIT 8`, id)
        .map(row => ({ name: row.name, uses: Number(row.uses) }));

    const name = userId => {
        const member = guild.members?.cache?.get?.(userId);
        return member?.user?.username || member?.displayName || userId;
    };

    const recentCases = query(`SELECT id, user_id, moderator_id, action, reason, created_at
        FROM mod_cases WHERE guild_id = ? ORDER BY id DESC LIMIT 6`, id)
        .map(row => ({
            id: row.id,
            action: row.action,
            target: name(row.user_id),
            moderator: name(row.moderator_id),
            reason: row.reason ? String(row.reason).slice(0, 120) : '',
            at: new Date(row.created_at * 1000).toISOString()
        }));

    const recentChanges = safe(() => db.listSettingChanges(id, { limit: 6 }).entries, []).map(entry => ({
        id: entry.id,
        label: labelFor(entry.key),
        summary: entry.reverted_by ? 'Reverted later' : 'Changed',
        by: entry.actor_name || (entry.source === 'bot' ? 'Oscar or a command' : entry.source),
        at: new Date(entry.created_at * 1000).toISOString()
    }));

    const online = Number.isFinite(guild.approximatePresenceCount) ? guild.approximatePresenceCount : null;
    const ping = Number(client.ws?.ping);

    return {
        server: {
            id,
            name: guild.name,
            members: guild.memberCount ?? guild.members?.cache?.size ?? 0,
            online
        },
        bot: {
            ping: Number.isFinite(ping) ? ping : -1,
            uptimeSeconds: Math.floor(Number(client.uptime || 0) / 1000)
        },
        modules: modules.map(m => ({ key: m.key, label: m.label, href: m.href, enabled: Boolean(config[m.key]) })),
        series: {
            days: days.map(d => ({ label: d.label })),
            joins: fill(days, joins),
            leaves: fill(days, leaves),
            messages: fill(days, messages),
            cases: fill(days, cases)
        },
        commands,
        recentCases,
        recentChanges
    };
}

module.exports = { overview, DAYS };
