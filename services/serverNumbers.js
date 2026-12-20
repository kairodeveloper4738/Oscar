'use strict';

// SERVER NUMBERS
//
// Every server that adds a ticket panel gets a number in the order it did so:
// the first is S1, the next S2, and so on. Oscar being in a server does not
// count; the number is handed out the first time the server posts a panel.
// A number is never given to another server, and removing the panel does not
// take it away. Ticket IDs end with it, like cyberflang-3gs2S1.

const fs = require('fs');
const path = require('path');
const app = require('../config/app');

const DATA_DIR = app.paths.data;
const DATA_FILE = path.join(DATA_DIR, 'serverNumbers.json');

function load() {
    try {
        const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        data.guilds ||= {};
        data.next ||= Object.keys(data.guilds).length + 1;
        return data;
    } catch {
        return { next: 1, guilds: {} };
    }
}

function save(data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temp, DATA_FILE);
}

/** The server's number, or null while it has no ticket panel. */
function get(guildId) {
    return load().guilds[guildId] ?? null;
}

/** Gives the server its number if it has none yet and returns it. */
function assign(guildId) {
    const data = load();
    if (data.guilds[guildId]) return data.guilds[guildId];

    data.guilds[guildId] = data.next;
    data.next += 1;
    save(data);

    return data.guilds[guildId];
}

/**
 * Numbers the servers that already had a panel before server numbers existed.
 * Servers listed in GUILD_IDS come first (so your own server is S1), then the
 * rest by the date of their first ticket, then by the order they were saved in.
 * Returns the guild IDs that were numbered, in order.
 */
function backfill(candidates, { firstTicketAt = {}, preferred = [] } = {}) {
    const order = [...new Set(candidates)]
        .map((id, index) => ({ id, index }))
        .filter(({ id }) => !get(id))
        .sort((a, b) => {
            const pa = preferred.indexOf(a.id);
            const pb = preferred.indexOf(b.id);
            if ((pa === -1) !== (pb === -1)) return pa === -1 ? 1 : -1;
            if (pa !== pb) return pa - pb;

            const ta = firstTicketAt[a.id] || '9999';
            const tb = firstTicketAt[b.id] || '9999';
            return ta === tb ? a.index - b.index : (ta < tb ? -1 : 1);
        });

    for (const { id } of order) assign(id);
    return order.map(({ id }) => id);
}

module.exports = { get, assign, backfill };
