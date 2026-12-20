'use strict';

// Standalone functional test suite for the /snipe system:
//   services/snipe.js, the snipe_messages table (services/database.js),
//   events/messageDelete.js,
//   events/messageDeleteBulk.js and commands/snipe.js.
// Run with: node tests/snipe.test.js
//
// Never touches Discord and needs no token. Uses an isolated throwaway
// SQLite file (see OSCAR_TEST_DB_PATH in services/database.js).

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-snipe-test-')), 'test.sqlite');
process.env.OSCAR_TEST_DB_PATH = TEST_DB_PATH;

const { PermissionFlagsBits, AuditLogEvent } = require('discord.js');
const snipe = require('../services/snipe');
const log = require('../utils/logger');
const { db } = require('../services/database');
const messageDeleteEvent = require('../events/messageDelete');
const messageDeleteBulkEvent = require('../events/messageDeleteBulk');
const snipeCommand = require('../commands/snipe');

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

let seq = 0;
function uid(prefix) {
    seq += 1;
    return `${prefix}${seq}${Date.now()}`;
}

function fakeMessage({ guildId, id = uid('m'), authorId = uid('u'), channelId = 'chan1', content = 'hello', bot = false, attachments = [] }) {
    return {
        id,
        guildId,
        guild: { id: guildId },
        channelId,
        channel: { id: channelId },
        author: { id: authorId, bot },
        content,
        createdTimestamp: Date.now(),
        attachments: new Map(attachments.map((a, i) => [String(i), a]))
    };
}

// What discord.js gives you when the message was not cached.
function partialOf(message) {
    return {
        id: message.id,
        guildId: message.guildId,
        guild: message.guild,
        channelId: message.channelId,
        channel: message.channel,
        author: null,
        content: null,
        attachments: new Map()
    };
}

function rowCount(guildId) {
    return db.prepare('SELECT COUNT(*) AS n FROM snipe_messages WHERE guild_id = ?').get(guildId).n;
}

// 1. schema

test('1. table and the three required indexes exist', () => {
    const indexes = db.prepare("PRAGMA index_list('snipe_messages')").all().map(i => i.name);

    assert.ok(indexes.includes('idx_snipe_guild_message'));
    assert.ok(indexes.includes('idx_snipe_guild_deleted'));
    assert.ok(indexes.includes('idx_snipe_guild_author_deleted'));

    const columns = db.prepare('PRAGMA table_info(snipe_messages)').all().map(c => c.name);

    for (const column of ['guild_id', 'message_id', 'channel_id', 'author_id', 'content', 'attachments', 'created_at', 'deleted_at', 'deleter_id']) {
        assert.ok(columns.includes(column), `missing column ${column}`);
    }
});

// 2. timezone / "today"

test('2. dayStartMs - UTC', () => {
    const noon = Date.UTC(2026, 0, 15, 12, 30, 15, 123);
    assert.strictEqual(snipe.dayStartMs(noon, 'UTC'), Date.UTC(2026, 0, 15));
    assert.strictEqual(snipe.dayStartMs(Date.UTC(2026, 0, 15), 'UTC'), Date.UTC(2026, 0, 15));
    assert.strictEqual(snipe.dayStartMs(Date.UTC(2026, 0, 15, 23, 59, 59, 999), 'UTC'), Date.UTC(2026, 0, 15));
});

test('3. dayStartMs - half-hour/45-minute offsets (Asia/Kathmandu, UTC+05:45)', () => {
    // 2026-01-15 20:00 UTC is already 01:45 on the 16th in Kathmandu.
    const ts = Date.UTC(2026, 0, 15, 20, 0, 0);
    // Kathmandu midnight of the 16th = 2026-01-15 18:15 UTC.
    assert.strictEqual(snipe.dayStartMs(ts, 'Asia/Kathmandu'), Date.UTC(2026, 0, 15, 18, 15, 0));
});

test('4. dayStartMs - DST days are not 24h (America/New_York)', () => {
    // Spring forward 2026-03-08: day is 23h. Local midnight = 05:00 UTC (EST).
    const spring = Date.UTC(2026, 2, 8, 20, 0, 0);
    assert.strictEqual(snipe.dayStartMs(spring, 'America/New_York'), Date.UTC(2026, 2, 8, 5, 0, 0));

    // Fall back 2026-11-01: day is 25h. Local midnight = 04:00 UTC (EDT).
    const fall = Date.UTC(2026, 10, 1, 20, 0, 0);
    assert.strictEqual(snipe.dayStartMs(fall, 'America/New_York'), Date.UTC(2026, 10, 1, 4, 0, 0));

    // Just before spring-forward midnight belongs to the previous day.
    const before = Date.UTC(2026, 2, 8, 4, 59, 59);
    assert.strictEqual(snipe.dayStartMs(before, 'America/New_York'), Date.UTC(2026, 2, 7, 5, 0, 0));
});

test('5. dayStartMs - 30-minute DST shift (Australia/Lord_Howe)', () => {
    // Result must be an instant whose own day key is the target day and
    // whose previous millisecond is the previous day.
    const messageActivity = require('../services/messageActivity');
    const ts = Date.UTC(2026, 9, 4, 12, 0, 0); // DST start day in Lord Howe
    const start = snipe.dayStartMs(ts, 'Australia/Lord_Howe');

    assert.strictEqual(
        messageActivity.dateKey(start, 'Australia/Lord_Howe'),
        messageActivity.dateKey(ts, 'Australia/Lord_Howe')
    );
    assert.notStrictEqual(
        messageActivity.dateKey(start - 1, 'Australia/Lord_Howe'),
        messageActivity.dateKey(ts, 'Australia/Lord_Howe')
    );
});

// 3. capture + deletion

test('6. captured message that is deleted becomes snipe-able with stored content', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'secret text' });

    assert.strictEqual(snipe.captureMessage(message), true);
    assert.strictEqual(snipe.getDeleted(g).total, 0, 'a captured but undeleted message must not be listed');

    // Deleted while uncached: the event carries no author/content.
    const row = snipe.recordDeletion(partialOf(message), { resolveDeleter: false });

    assert.ok(row);
    assert.strictEqual(row.author_id, message.author.id);
    assert.strictEqual(row.content, 'secret text');
    assert.strictEqual(row.channel_id, 'chan1');
    assert.ok(row.deleted_at >= row.created_at);
    assert.strictEqual(row.deleter_id, null);

    const result = snipe.getDeleted(g);
    assert.strictEqual(result.total, 1);
    assert.strictEqual(result.rows[0].message_id, message.id);
});

test('7. content from the delete event (reflects edits) wins over the stored copy', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'original' });
    snipe.captureMessage(message);

    const edited = { ...message, content: 'edited version' };
    snipe.recordDeletion(edited, { resolveDeleter: false });

    assert.strictEqual(snipe.getDeleted(g).rows[0].content, 'edited version');
});

test('8. a message never captured is still recorded when the event has the data', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'from cache only' });

    assert.ok(snipe.recordDeletion(message, { resolveDeleter: false }));
    assert.strictEqual(snipe.getDeleted(g).rows[0].content, 'from cache only');
});

test('9. uncached AND uncaptured deletion (unknown author) records nothing', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g });

    assert.strictEqual(snipe.recordDeletion(partialOf(message), { resolveDeleter: false }), null);
    assert.strictEqual(rowCount(g), 0);
});

test('10. duplicate delete events do not move deleted_at or double count', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g });
    snipe.captureMessage(message);

    const first = snipe.recordDeletion(message, { resolveDeleter: false });
    const second = snipe.recordDeletion(message, { resolveDeleter: false });

    assert.ok(first);
    assert.strictEqual(second, null);
    assert.strictEqual(snipe.getDeleted(g).total, 1);
    assert.strictEqual(
        db.prepare('SELECT deleted_at FROM snipe_messages WHERE guild_id = ? AND message_id = ?').get(g, message.id).deleted_at,
        first.deleted_at
    );
});

test('11. bot messages, empty messages and DMs are ignored', () => {
    const g = uid('g');

    assert.strictEqual(snipe.captureMessage(fakeMessage({ guildId: g, bot: true })), false);
    assert.strictEqual(snipe.captureMessage(fakeMessage({ guildId: g, content: '' })), false);
    assert.strictEqual(snipe.recordDeletion(fakeMessage({ guildId: g, bot: true }), { resolveDeleter: false }), null);
    assert.strictEqual(snipe.recordDeletion({ ...fakeMessage({ guildId: g }), guildId: null, guild: null }), null);
    assert.strictEqual(rowCount(g), 0);
});

test('12. attachment-only messages are kept with metadata', () => {
    const g = uid('g');
    const message = fakeMessage({
        guildId: g,
        content: '',
        attachments: [{ name: 'cat.png', url: 'https://cdn.example/cat.png', size: 2048, contentType: 'image/png' }]
    });

    assert.strictEqual(snipe.captureMessage(message), true);
    snipe.recordDeletion(partialOf(message), { resolveDeleter: false });

    const [row] = snipe.getDeleted(g).rows;
    assert.strictEqual(row.attachmentList.length, 1);
    assert.strictEqual(row.attachmentList[0].name, 'cat.png');
    assert.strictEqual(row.attachmentList[0].url, 'https://cdn.example/cat.png');
});

test('13. overlong content is clipped to Discord\'s maximum', () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'x'.repeat(9000) });
    snipe.captureMessage(message);
    snipe.recordDeletion(message, { resolveDeleter: false });

    assert.strictEqual(snipe.getDeleted(g).rows[0].content.length, snipe.MAX_CONTENT_LENGTH);
});

test('14. bulk deletion records every message and leaves the deleter unknown', () => {
    const g = uid('g');
    const a = fakeMessage({ guildId: g, content: 'one' });
    const b = fakeMessage({ guildId: g, content: 'two' });
    snipe.captureMessage(a);
    snipe.captureMessage(b);

    const collection = new Map([[a.id, partialOf(a)], [b.id, partialOf(b)]]);

    assert.strictEqual(snipe.recordBulkDeletion(collection), 2);
    assert.strictEqual(snipe.getDeleted(g, { all: true }).total, 2);
    assert.ok(snipe.getDeleted(g, { all: true }).rows.every(r => r.deleter_id === null));
});

// 4. query

function seedDeleted(g, entries) {
    // entries: [{ authorId, content, deletedAt }]
    return entries.map((entry, i) => {
        const id = uid('seed');
        db.prepare(
            'INSERT INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,created_at,deleted_at) VALUES(?,?,?,?,?,?,?)'
        ).run(g, id, 'chan1', entry.authorId, entry.content, entry.deletedAt - 1000, entry.deletedAt);
        return id;
    });
}

test('15. results are newest-first and count limits them', () => {
    const g = uid('g');
    const now = Date.now();

    seedDeleted(g, [
        { authorId: 'a', content: 'oldest', deletedAt: now - 3000 },
        { authorId: 'a', content: 'middle', deletedAt: now - 2000 },
        { authorId: 'b', content: 'newest', deletedAt: now - 1000 }
    ]);

    assert.deepStrictEqual(snipe.getDeleted(g, { limit: 1 }).rows.map(r => r.content), ['newest']);
    assert.deepStrictEqual(snipe.getDeleted(g, { limit: 2 }).rows.map(r => r.content), ['newest', 'middle']);
    assert.deepStrictEqual(snipe.getDeleted(g, { limit: 3 }).rows.map(r => r.content), ['newest', 'middle', 'oldest']);
    assert.deepStrictEqual(snipe.getDeleted(g, { all: true }).rows.map(r => r.content), ['newest', 'middle', 'oldest']);
    assert.strictEqual(snipe.getDeleted(g, { limit: 1 }).total, 3);
});

test('16. author filter returns only that author\'s messages', () => {
    const g = uid('g');
    const now = Date.now();

    seedDeleted(g, [
        { authorId: 'alice', content: 'a1', deletedAt: now - 3000 },
        { authorId: 'bob', content: 'b1', deletedAt: now - 2000 },
        { authorId: 'alice', content: 'a2', deletedAt: now - 1000 }
    ]);

    const result = snipe.getDeleted(g, { all: true, authorId: 'alice' });

    assert.deepStrictEqual(result.rows.map(r => r.content), ['a2', 'a1']);
    assert.strictEqual(result.total, 2);
    assert.strictEqual(snipe.getDeleted(g, { all: true, authorId: 'nobody' }).total, 0);
});

test('17. every query is guild-scoped, even with identical ids', () => {
    const gA = uid('g');
    const gB = uid('g');
    const message = fakeMessage({ guildId: gA, authorId: 'sharedUser', id: 'sharedMessageId', content: 'in A' });

    snipe.captureMessage(message);
    snipe.recordDeletion(message, { resolveDeleter: false });

    // Same message id and author in another guild.
    const other = fakeMessage({ guildId: gB, authorId: 'sharedUser', id: 'sharedMessageId', content: 'in B' });
    snipe.captureMessage(other);
    snipe.recordDeletion(other, { resolveDeleter: false });

    assert.deepStrictEqual(snipe.getDeleted(gA, { all: true }).rows.map(r => r.content), ['in A']);
    assert.deepStrictEqual(snipe.getDeleted(gB, { all: true }).rows.map(r => r.content), ['in B']);
    assert.deepStrictEqual(snipe.getDeleted(gA, { all: true, authorId: 'sharedUser' }).rows.map(r => r.content), ['in A']);
    assert.strictEqual(snipe.getDeleted(uid('g'), { all: true }).total, 0);
});

test('18. only today\'s deletions are returned, even before cleanup runs', () => {
    const g = uid('g');
    const dayStart = snipe.dayStartMs();

    seedDeleted(g, [
        { authorId: 'a', content: 'yesterday', deletedAt: dayStart - 1 },
        { authorId: 'a', content: 'start of today', deletedAt: dayStart },
        { authorId: 'a', content: 'now', deletedAt: Date.now() }
    ]);

    assert.deepStrictEqual(
        snipe.getDeleted(g, { all: true }).rows.map(r => r.content),
        ['now', 'start of today']
    );
});

// 5. cleanup

test('19. cleanup removes old records and keeps today\'s', () => {
    const g = uid('g');
    const now = Date.now();
    const dayStart = snipe.dayStartMs(now);

    seedDeleted(g, [
        { authorId: 'a', content: 'deleted yesterday', deletedAt: dayStart - 60_000 },
        { authorId: 'a', content: 'deleted at start of today', deletedAt: dayStart },
        { authorId: 'a', content: 'deleted just now', deletedAt: now }
    ]);

    // Pending (never deleted) rows: one too old, one recent.
    db.prepare('INSERT INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,created_at) VALUES(?,?,?,?,?,?)')
        .run(g, uid('old'), 'chan1', 'a', 'old pending', now - snipe.PENDING_RETENTION_MS - 1000);
    db.prepare('INSERT INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,created_at) VALUES(?,?,?,?,?,?)')
        .run(g, uid('new'), 'chan1', 'a', 'recent pending', now - 60_000);

    const removed = snipe.cleanup(now);
    assert.ok(removed >= 2);

    const left = db.prepare('SELECT content FROM snipe_messages WHERE guild_id = ? ORDER BY content').all(g).map(r => r.content);
    assert.deepStrictEqual(left, ['deleted at start of today', 'deleted just now', 'recent pending']);
});

test('20. a pending message from yesterday evening survives and can still be sniped today', () => {
    const g = uid('g');
    const now = Date.now();
    const message = fakeMessage({ guildId: g, content: 'sent late yesterday' });

    db.prepare('INSERT INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,created_at) VALUES(?,?,?,?,?,?)')
        .run(g, message.id, 'chan1', message.author.id, 'sent late yesterday', now - 3 * 3600_000);

    snipe.cleanup(now);
    snipe.recordDeletion(partialOf(message), { resolveDeleter: false });

    assert.strictEqual(snipe.getDeleted(g).rows[0].content, 'sent late yesterday');
});

// 6. deleter resolution (audit log)

function fakeAuditGuild(guildId, { canView = true, entries = [] } = {}) {
    const guild = {
        id: guildId,
        entriesNow: entries,
        members: { me: { permissions: { has: flag => canView && flag === PermissionFlagsBits.ViewAuditLog } } },
        calls: [],
        async fetchAuditLogs(options) {
            guild.calls.push(options);
            return { entries: new Map(guild.entriesNow.map(e => [e.id, e])) };
        }
    };
    return guild;
}

function auditEntry({ id, executorId = 'mod1', targetId, channelId = 'chan1', count = 1, createdTimestamp = Date.now() }) {
    return { id, executorId, target: { id: targetId }, extra: { channel: { id: channelId }, count }, createdTimestamp };
}

function deletedItem(g, { authorId, channelId = 'chan1', content = 'x' }) {
    const message = fakeMessage({ guildId: g, authorId, channelId, content });
    snipe.captureMessage(message);
    const row = snipe.recordDeletion(message, { resolveDeleter: false });
    return { messageId: row.message_id, authorId, channelId, deletedAt: row.deleted_at };
}

function deleterOf(g, item) {
    return db.prepare('SELECT deleter_id FROM snipe_messages WHERE guild_id = ? AND message_id = ?').get(g, item.messageId).deleter_id;
}

test('21. moderator deletion is attributed when a fresh matching audit entry exists', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim' });
    const guild = fakeAuditGuild(g, { entries: [auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA' })] });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 1);
    assert.strictEqual(deleterOf(g, item), 'modA');
    assert.strictEqual(guild.calls[0].type, AuditLogEvent.MessageDelete);
});

test('22. self-delete (no audit entry) stays unknown - the author is never the deleter', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'selfDeleter' });
    const guild = fakeAuditGuild(g, { entries: [] });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('23. no ViewAuditLog permission: unknown, and Discord is never queried', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim' });
    const guild = fakeAuditGuild(g, { canView: false, entries: [auditEntry({ id: 'e1', targetId: 'victim' })] });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(guild.calls.length, 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('24. entry for a different channel or different author is not a match', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim', channelId: 'chanA' });
    const guild = fakeAuditGuild(g, {
        entries: [
            auditEntry({ id: 'e1', targetId: 'victim', channelId: 'chanB' }),
            auditEntry({ id: 'e2', targetId: 'someoneElse', channelId: 'chanA' })
        ]
    });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('25. two moderators matching the same author/channel is ambiguous: unknown', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim' });
    const guild = fakeAuditGuild(g, {
        entries: [
            auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA' }),
            auditEntry({ id: 'e2', targetId: 'victim', executorId: 'modB' })
        ]
    });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('26. an old entry with no baseline is not evidence (e.g. after a restart)', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim' });
    const guild = fakeAuditGuild(g, {
        entries: [auditEntry({ id: 'e1', targetId: 'victim', count: 4, createdTimestamp: Date.now() - 10 * 60_000 })]
    });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('27. Discord folds repeat deletions into one entry: only a count increase counts', async () => {
    const g = uid('g');

    // First deletion: new entry with count 1.
    const first = deletedItem(g, { authorId: 'victim' });
    const guild = fakeAuditGuild(g, { entries: [auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA', count: 1 })] });
    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [first]), 1);
    assert.strictEqual(deleterOf(g, first), 'modA');

    // The victim now deletes their OWN message: the entry is unchanged.
    const selfDeleted = deletedItem(g, { authorId: 'victim' });
    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [selfDeleted]), 0);
    assert.strictEqual(deleterOf(g, selfDeleted), null, 'unchanged count must not be blamed on the moderator again');

    // The moderator deletes another one: same entry, count 2 -> 3.
    guild.entriesNow = [auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA', count: 2 })];
    const second = deletedItem(g, { authorId: 'victim' });
    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [second]), 1);
    assert.strictEqual(deleterOf(g, second), 'modA');
});

test('28. an increase that does not match the number of waiting deletions is unknown', async () => {
    const g = uid('g');
    const item = deletedItem(g, { authorId: 'victim' });

    // The entry says 3 deletions happened, but we only know about 1.
    const guild = fakeAuditGuild(g, { entries: [auditEntry({ id: 'e1', targetId: 'victim', count: 3 })] });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, [item]), 0);
    assert.strictEqual(deleterOf(g, item), null);
});

test('29. a batch of N deletions by one moderator is attributed when the entry says N', async () => {
    const g = uid('g');
    const items = [1, 2, 3].map(() => deletedItem(g, { authorId: 'victim' }));
    const guild = fakeAuditGuild(g, { entries: [auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA', count: 3 })] });

    assert.strictEqual(await snipe.resolveDeleterBatch(guild, items), 3);
    assert.ok(items.every(item => deleterOf(g, item) === 'modA'));
});

test('30. an audit API failure is swallowed by the scheduler path and leaves the deleter unknown', async () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, authorId: 'victim' });
    snipe.captureMessage(message);

    const guild = fakeAuditGuild(g, { entries: [] });
    guild.fetchAuditLogs = async () => { throw new Error('Missing Access'); };
    message.guild = guild;

    const errors = [];
    const originalError = log.error;
    log.error = (...args) => errors.push(args);

    try {
        snipe.recordDeletion(message); // schedules the real timer
        await new Promise(resolve => setTimeout(resolve, snipe.AUDIT_DELAY_MS + 300));
    } finally {
        log.error = originalError;
    }

    assert.ok(errors.some(args => String(args[0]).includes('deleter lookup failed')));
    assert.strictEqual(snipe.getDeleted(g).rows[0].deleter_id, null);
});

test('31. scheduled lookups batch into one audit log fetch per guild', async () => {
    const g = uid('g');
    const guild = fakeAuditGuild(g, { entries: [auditEntry({ id: 'e1', targetId: 'victim', executorId: 'modA', count: 2 })] });

    const messages = [1, 2].map(() => {
        const m = fakeMessage({ guildId: g, authorId: 'victim' });
        m.guild = guild;
        snipe.captureMessage(m);
        return m;
    });

    messages.forEach(m => snipe.recordDeletion(m));
    await new Promise(resolve => setTimeout(resolve, snipe.AUDIT_DELAY_MS + 300));

    assert.strictEqual(guild.calls.length, 1);
    assert.ok(snipe.getDeleted(g, { all: true }).rows.every(r => r.deleter_id === 'modA'));
});

// 7. event: messagedelete

test('32. messageDelete: event records the deleted message for snipe', async () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'ordinary message' });
    snipe.captureMessage(message);

    await messageDeleteEvent.execute(message);

    assert.strictEqual(snipe.getDeleted(g).rows[0].content, 'ordinary message');
});

test('33. messageDelete: duplicate delete event keeps exactly one snipe row', async () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'deleted twice' });
    snipe.captureMessage(message);

    await messageDeleteEvent.execute(message);
    await messageDeleteEvent.execute(message);

    assert.strictEqual(snipe.getDeleted(g, { all: true }).total, 1);
});

test('36. messageDelete: a snipe failure is logged and never throws', async () => {
    const g = uid('g');
    const message = fakeMessage({ guildId: g, content: 'boom' });

    const original = snipe.recordDeletion;
    const originalError = log.error;
    const errors = [];
    snipe.recordDeletion = () => { throw new Error('snipe exploded'); };
    log.error = (...args) => errors.push(args);

    try {
        await messageDeleteEvent.execute(message);
    } finally {
        snipe.recordDeletion = original;
        log.error = originalError;
    }

    assert.ok(errors.some(args => String(args[0]).includes('Snipe deletion tracking failed')));
});

test('37. messageDeleteBulk event records snipe entries and never throws', async () => {
    const g = uid('g');
    const a = fakeMessage({ guildId: g, content: 'bulk one' });
    const b = fakeMessage({ guildId: g, content: 'bulk two' });
    snipe.captureMessage(a);
    snipe.captureMessage(b);

    await messageDeleteBulkEvent.execute(new Map([[a.id, a], [b.id, partialOf(b)]]));

    assert.deepStrictEqual(
        snipe.getDeleted(g, { all: true }).rows.map(r => r.content).sort(),
        ['bulk one', 'bulk two']
    );

    // A malformed collection is logged, not thrown.
    const originalError = log.error;
    log.error = () => {};
    try {
        await messageDeleteBulkEvent.execute(null);
    } finally {
        log.error = originalError;
    }
});

// 8. command

function fakeMember({ admin = false, moderate = false } = {}) {
    return {
        id: uid('member'),
        permissions: {
            has: flag =>
                (admin && flag === PermissionFlagsBits.Administrator) ||
                (moderate && flag === PermissionFlagsBits.ModerateMembers)
        },
        roles: { cache: { some: () => false } }
    };
}

function fakeInteraction({ guildId, member, count = null, all = null, user = null }) {
    const replies = [];
    return {
        replies,
        guild: guildId ? { id: guildId } : null,
        member,
        user: { id: member.id },
        options: {
            getInteger: name => (name === 'count' ? count : null),
            getBoolean: name => (name === 'all' ? all : null),
            getUser: name => (name === 'user' ? user : null)
        },
        replied: false,
        deferred: false,
        async reply(payload) { replies.push(payload); this.replied = true; },
        async followUp(payload) { replies.push(payload); },
        async editReply(payload) { replies.push(payload); },
        async fetchReply() {
            return { createMessageComponentCollector: () => ({ on() {} }) };
        }
    };
}

test('38. command: definition is valid, uniquely named and exposes count/all/user', () => {
    const json = snipeCommand.data.toJSON();

    assert.strictEqual(json.name, 'snipe');
    assert.deepStrictEqual(json.options.map(o => o.name), ['count', 'all', 'user']);
    assert.ok(json.options.every(o => !o.required));
    assert.strictEqual(json.options.find(o => o.name === 'count').max_value, snipe.MAX_COUNT);
    assert.strictEqual(typeof snipeCommand.execute, 'function');
});

test('39. command: members without staff access are denied', async () => {
    const interaction = fakeInteraction({ guildId: uid('g'), member: fakeMember() });
    await snipeCommand.execute(interaction);

    assert.strictEqual(interaction.replies[0].content, 'You do not have permission to use this command.');
});

test('40. command: user filter is administrator-only (staff are denied, admins allowed)', async () => {
    const g = uid('g');
    seedDeleted(g, [{ authorId: 'target', content: 'their message', deletedAt: Date.now() }]);

    const staff = fakeInteraction({ guildId: g, member: fakeMember({ moderate: true }), user: { id: 'target' } });
    await snipeCommand.execute(staff);
    assert.strictEqual(staff.replies[0].content, 'You do not have permission to use this option.');

    const admin = fakeInteraction({ guildId: g, member: fakeMember({ admin: true }), user: { id: 'target' } });
    await snipeCommand.execute(admin);
    assert.strictEqual(admin.replies[0].embeds[0].data.title, 'Deleted Message');
    assert.strictEqual(admin.replies[0].embeds[0].data.description, 'their message');
});

test('41. command: empty results and empty user results use the specified wording', async () => {
    const g = uid('g');
    const member = fakeMember({ admin: true });

    const none = fakeInteraction({ guildId: g, member });
    await snipeCommand.execute(none);
    assert.strictEqual(none.replies[0].content, 'No deleted messages found.');

    const noneForUser = fakeInteraction({ guildId: g, member, user: { id: 'ghost' } });
    await snipeCommand.execute(noneForUser);
    assert.strictEqual(noneForUser.replies[0].content, 'No deleted messages found for this user.');
});

test('42. command: invalid count and count+all combinations are rejected', async () => {
    const g = uid('g');
    const member = fakeMember({ moderate: true });

    const tooBig = fakeInteraction({ guildId: g, member, count: snipe.MAX_COUNT + 1 });
    await snipeCommand.execute(tooBig);
    assert.strictEqual(tooBig.replies[0].content, 'Please provide a valid number.');

    const zero = fakeInteraction({ guildId: g, member, count: 0 });
    await snipeCommand.execute(zero);
    assert.strictEqual(zero.replies[0].content, 'Please provide a valid number.');

    const both = fakeInteraction({ guildId: g, member, count: 2, all: true });
    await snipeCommand.execute(both);
    assert.strictEqual(both.replies[0].content, 'Use either count or all, not both.');
});

test('43. command: default shows the latest one; count and all show the right amounts; replies are ephemeral', async () => {
    const g = uid('g');
    const now = Date.now();
    seedDeleted(g, [1, 2, 3, 4].map(n => ({ authorId: 'a', content: `message ${n}`, deletedAt: now - (5 - n) * 1000 })));

    const member = fakeMember({ moderate: true });

    const one = fakeInteraction({ guildId: g, member });
    await snipeCommand.execute(one);
    assert.strictEqual(one.replies[0].embeds[0].data.description, 'message 4');
    assert.strictEqual(one.replies[0].flags, 64);

    const two = fakeInteraction({ guildId: g, member, count: 2 });
    await snipeCommand.execute(two);
    const twoText = two.replies[0].embeds[0].data.description;
    assert.ok(twoText.includes('message 4') && twoText.includes('message 3'));
    assert.ok(!twoText.includes('message 2'));

    const all = fakeInteraction({ guildId: g, member, all: true });
    await snipeCommand.execute(all);
    const allText = all.replies[0].embeds[0].data.description;
    assert.ok(['message 4', 'message 3', 'message 2', 'message 1'].every(t => allText.includes(t)));
    assert.ok(allText.indexOf('message 4') < allText.indexOf('message 1'), 'newest first');
});

test('44. command: pages always fit Discord\'s embed limits', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
        author_id: '123456789012345678',
        channel_id: '123456789012345678',
        deleted_at: Date.now() - i * 1000,
        deleter_id: i % 2 ? '987654321098765432' : null,
        content: `line\n`.repeat(200),
        attachmentList: Array.from({ length: 12 }, (_, n) => ({
            name: `file${n}.png`,
            url: `https://cdn.discordapp.com/attachments/1/2/${'x'.repeat(100)}${n}.png`,
            size: 123456
        }))
    }));

    const pages = snipeCommand._internals.buildPages(rows);

    assert.ok(pages.length > 1);
    assert.strictEqual(pages.reduce((n, page) => n + page.length, 0), rows.length, 'no entry may be lost');

    for (const page of pages) {
        assert.ok(page.length <= 5);
        assert.ok(page.join('\n\n').length <= 4000, 'description limit');
    }

    const single = snipeCommand._internals.buildSingleEmbed({ ...rows[0], content: 'y'.repeat(snipe.MAX_CONTENT_LENGTH) }, 'footer');
    const total =
        (single.data.title || '').length +
        (single.data.description || '').length +
        single.data.fields.reduce((n, f) => n + f.name.length + f.value.length, 0) +
        (single.data.footer?.text || '').length;

    assert.ok(single.data.description.length <= 4096);
    assert.ok(single.data.fields.every(f => f.value.length <= 1024));
    assert.ok(total <= 6000, `embed total ${total}`);
});

test('45. command: deleter shows as Unknown unless reliably resolved; author is never labelled deleter', async () => {
    const g = uid('g');
    const member = fakeMember({ moderate: true });
    const ids = seedDeleted(g, [{ authorId: 'author1', content: 'hi', deletedAt: Date.now() }]);

    const unknown = fakeInteraction({ guildId: g, member });
    await snipeCommand.execute(unknown);
    const field = name => unknown.replies[0].embeds[0].data.fields.find(f => f.name === name);

    assert.strictEqual(field('Deleted by').value, 'Unknown');
    assert.strictEqual(field('Author').value, '<@author1>');

    db.prepare('UPDATE snipe_messages SET deleter_id = ? WHERE guild_id = ? AND message_id = ?').run('mod9', g, ids[0]);

    const known = fakeInteraction({ guildId: g, member });
    await snipeCommand.execute(known);
    assert.strictEqual(known.replies[0].embeds[0].data.fields.find(f => f.name === 'Deleted by').value, '<@mod9>');
});

test('46. command: internal errors are logged, never shown to Discord', async () => {
    const original = snipe.getDeleted;
    const originalError = log.error;
    const logged = [];
    snipe.getDeleted = () => { throw new Error('database is on fire\n    at secret/stack/trace.js:1'); };
    log.error = (...args) => logged.push(args);

    const interaction = fakeInteraction({ guildId: uid('g'), member: fakeMember({ moderate: true }) });

    try {
        await snipeCommand.execute(interaction);
    } finally {
        snipe.getDeleted = original;
        log.error = originalError;
    }

    assert.strictEqual(interaction.replies[0].content, 'Something went wrong while fetching deleted messages.');
    assert.ok(!JSON.stringify(interaction.replies).includes('stack'));
    assert.ok(logged.length >= 1);
});

// Runner

(async () => {
    let passed = 0;
    let failed = 0;
    const failures = [];

    for (const { name, fn } of tests) {
        try {
            await fn();
            passed++;
            console.log(`  ok - ${name}`);
        } catch (err) {
            failed++;
            failures.push({ name, err });
            console.log(`  FAIL - ${name}`);
            console.log(`         ${err.message}`);
        }
    }

    console.log(`\n${passed} passed, ${failed} failed`);

    if (failed) {
        console.log('\nFailures:');
        for (const { name, err } of failures) {
            console.log(`  - ${name}: ${err.stack || err.message}`);
        }
    }

    process.exitCode = failed ? 1 : 0;

    try {
        fs.rmSync(path.dirname(TEST_DB_PATH), { recursive: true, force: true });
    } catch {
        // best-effort cleanup only
    }
})();
