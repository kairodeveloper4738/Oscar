'use strict';

const database = require('./database');

const MAX_WORDS = 200;
const cache = new Map();

function db() {
    return database.db;
}

function normalize(word) {
    return String(word || '').trim().toLowerCase();
}

function list(guildId) {
    return db().prepare('SELECT word FROM bad_words WHERE guild_id = ? ORDER BY word').all(guildId).map(r => r.word);
}

function add(guildId, word) {
    const clean = normalize(word);
    if (clean.length < 2 || clean.length > 32) return 'length';
    if (list(guildId).length >= MAX_WORDS) return 'full';
    const added = db().prepare('INSERT OR IGNORE INTO bad_words (guild_id, word) VALUES (?, ?)').run(guildId, clean).changes > 0;
    cache.delete(guildId);
    return added ? 'added' : 'exists';
}

function remove(guildId, word) {
    const removed = db().prepare('DELETE FROM bad_words WHERE guild_id = ? AND word = ?').run(guildId, normalize(word)).changes > 0;
    cache.delete(guildId);
    return removed;
}

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pattern(guildId) {
    if (cache.has(guildId)) return cache.get(guildId);
    const words = list(guildId);
    const regex = words.length
        ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'iu')
        : null;
    cache.set(guildId, regex);
    return regex;
}

// Whole-word match, so "class" never trips a filter for "ass".
function match(guildId, content) {
    const regex = pattern(guildId);
    return !!regex && regex.test(content || '');
}

module.exports = { list, add, remove, match };
