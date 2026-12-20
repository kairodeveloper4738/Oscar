'use strict';

// EDIT AND REACTION SNIPE
//
// Short-lived, persistent history of edited messages and removed
// reactions, per channel. Records survive restarts and expire after
// RETENTION_MS. Deleted messages are handled separately by services/snipe.js.

const RETENTION_MS = 10 * 60 * 1000;
const MAX_PER_CHANNEL = 10;
const MAX_CHANNELS = 2000;
const MAX_TEXT = 1500;

const stores = { edit: new Map(), reaction: new Map() };
const database = require('./database').db;

function persist(kind, channelId, entry) {
    database.prepare('INSERT INTO snipe_live(kind,channel_id,user_id,before_text,after_text,emoji,message_id,url,at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(kind, channelId, entry.authorId || entry.userId, entry.before || null, entry.after || null, entry.emoji || null, entry.messageId, entry.url, entry.at);
    database.prepare(`DELETE FROM snipe_live WHERE id IN (SELECT id FROM snipe_live WHERE kind=? AND channel_id=? ORDER BY at DESC,id DESC LIMIT -1 OFFSET ?)` )
        .run(kind, channelId, MAX_PER_CHANNEL);
}

function push(kind, channelId, entry) {
    const store = stores[kind];
    const list = store.get(channelId) ?? [];

    persist(kind, channelId, entry);
    list.unshift(entry);
    if (list.length > MAX_PER_CHANNEL) list.length = MAX_PER_CHANNEL;

    // Re-insert so the Map stays ordered by last activity.
    store.delete(channelId);
    store.set(channelId, list);

    while (store.size > MAX_CHANNELS) {
        store.delete(store.keys().next().value);
    }
}

const clip = text => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

function recordEdit(oldMessage, newMessage, now = Date.now()) {
    const author = newMessage.author ?? oldMessage.author;

    if (!newMessage.guildId && !newMessage.guild) return false;
    if (!author || author.bot) return false;

    // Uncached messages arrive without their old text; nothing to show.
    if (typeof oldMessage.content !== 'string' || typeof newMessage.content !== 'string') return false;
    if (oldMessage.content === newMessage.content) return false;

    push('edit', newMessage.channelId ?? newMessage.channel?.id, {
        authorId: author.id,
        before: clip(oldMessage.content),
        after: clip(newMessage.content),
        messageId: newMessage.id,
        url: newMessage.url ?? null,
        at: now
    });

    return true;
}

function recordReactionRemove(reaction, user, now = Date.now()) {
    if (!user || user.bot) return false;

    const message = reaction.message;
    if (!message?.guildId && !message?.guild) return false;

    push('reaction', message.channelId ?? message.channel?.id, {
        userId: user.id,
        emoji: reaction.emoji?.id ? `<${reaction.emoji.animated ? 'a' : ''}:${reaction.emoji.name}:${reaction.emoji.id}>` : (reaction.emoji?.name ?? '?'),
        messageId: message.id,
        url: message.url ?? null,
        at: now
    });

    return true;
}

function get(kind, channelId, limit = 1, now = Date.now()) {
    if (!['edit', 'reaction'].includes(kind)) return [];
    const rows = database.prepare('SELECT user_id,before_text,after_text,emoji,message_id,url,at FROM snipe_live WHERE kind=? AND channel_id=? AND at>=? ORDER BY at DESC,id DESC LIMIT ?')
        .all(kind, channelId, now - RETENTION_MS, Math.max(1, Math.min(limit, MAX_PER_CHANNEL)));
    return rows.map(row => kind === 'edit'
        ? { authorId: row.user_id, before: row.before_text || '', after: row.after_text || '', messageId: row.message_id, url: row.url, at: row.at }
        : { userId: row.user_id, emoji: row.emoji || '?', messageId: row.message_id, url: row.url, at: row.at });
}

function sweep(now = Date.now()) {
    database.prepare('DELETE FROM snipe_live WHERE at < ?').run(now - RETENTION_MS);
    for (const store of Object.values(stores)) {
        for (const [channelId, list] of store) {
            const fresh = list.filter(entry => now - entry.at < RETENTION_MS);
            if (fresh.length) store.set(channelId, fresh);
            else store.delete(channelId);
        }
    }
}

let timer = null;

function start() {
    if (timer) return;
    timer = setInterval(() => sweep(), 5 * 60 * 1000);
    timer.unref?.();
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
}

function _reset() {
    stores.edit.clear();
    stores.reaction.clear();
    database.prepare('DELETE FROM snipe_live').run();
}

module.exports = { RETENTION_MS, MAX_PER_CHANNEL, recordEdit, recordReactionRemove, get, sweep, start, stop, _reset };
