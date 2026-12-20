'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

const DEFAULT_COLOR = 0xD4AF37;

const PRESETS = {
    gold: 0xD4AF37,
    ocean: 0x2563EB,
    emerald: 0x10B981,
    crimson: 0xDC2626,
    violet: 0x7C3AED,
    rose: 0xDB2777,
    sunset: 0xF97316,
    slate: 0x475569
};

const context = new AsyncLocalStorage();
const cache = new Map();

// The database is loaded on demand so embeds stay usable without it.
function database() {
    return require('./database').db;
}

function get(guildId) {
    if (!guildId) return DEFAULT_COLOR;
    if (cache.has(guildId)) return cache.get(guildId);

    let color = DEFAULT_COLOR;
    try {
        const row = database()
            .prepare('SELECT color FROM guild_theme WHERE guild_id = ?')
            .get(guildId);
        if (row) color = row.color;
    } catch {
        return DEFAULT_COLOR;
    }

    cache.set(guildId, color);
    return color;
}

function set(guildId, color) {
    database()
        .prepare(
            'INSERT INTO guild_theme (guild_id, color) VALUES (?, ?) ' +
            'ON CONFLICT(guild_id) DO UPDATE SET color = excluded.color'
        )
        .run(guildId, color);
    cache.set(guildId, color);
}

function reset(guildId) {
    database().prepare('DELETE FROM guild_theme WHERE guild_id = ?').run(guildId);
    cache.set(guildId, DEFAULT_COLOR);
}

function current() {
    const store = context.getStore();
    return store && store.guildId ? get(store.guildId) : DEFAULT_COLOR;
}

function run(guildId, fn) {
    return context.run({ guildId }, fn);
}

function parseHex(input) {
    const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(input || '').trim());
    if (!match) return null;
    let hex = match[1];
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    return parseInt(hex, 16);
}

function toHex(color) {
    return '#' + color.toString(16).padStart(6, '0').toUpperCase();
}

module.exports = { DEFAULT_COLOR, PRESETS, get, set, reset, current, run, parseHex, toHex };
