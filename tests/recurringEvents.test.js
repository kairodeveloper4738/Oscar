'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFile = path.join(os.tmpdir(), `oscar-recurring-${process.pid}.sqlite`);
process.env.OSCAR_TEST_DB_PATH = dbFile;
const database = require('../services/database');
const events = require('../services/scheduledEvents');

(async () => {
    const now = Date.now();
    const id = events.create({ guildId: 'rec-guild', channelId: 'rec-channel', title: 'Weekly game night', startsAt: now - 1000, remindMinutes: 30, createdBy: 'host', repeatIntervalMs: 7 * 86400000, repeatUntil: now + 15 * 86400000 }, now - 1000);
    assert.ok(id);
    const first = events.get(id);
    assert.equal(first.repeat_interval_ms, 7 * 86400000);
    assert.equal(first.repeat_until, now + 15 * 86400000);
    const sent = [];
    const channel = { id: 'rec-channel', send: async payload => { sent.push(payload); return { id: `message-${sent.length}` }; } };
    const client = { channels: { cache: new Map([['rec-channel', channel]]) } };
    await events.tick(client, now);
    assert.equal(events.get(id).status, 'started');
    const next = database.db.prepare("SELECT * FROM events WHERE guild_id=? AND status='scheduled' ORDER BY starts_at LIMIT 1").get('rec-guild');
    assert.ok(next, 'next recurring occurrence is scheduled');
    assert.equal(next.starts_at, first.starts_at + 7 * 86400000);
    assert.equal(next.repeat_interval_ms, first.repeat_interval_ms);
    assert.equal(next.repeat_until, first.repeat_until);
    assert.equal(sent.length, 2, 'start announcement and next RSVP post are published');
    assert.equal(events.counts(next.id).going, 0, 'each recurrence starts with fresh RSVPs');
    assert.equal(events.create({ guildId: 'bad-repeat', channelId: 'c', title: 'Bad', startsAt: now + 1000, createdBy: 'h', repeatIntervalMs: 86400000, repeatUntil: null }), null);
    console.log('Recurring event lifecycle passed: recurrence creates a fresh RSVP event and preserves the schedule.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    try { database.db.close(); } catch {}
    for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbFile + suffix); } catch {} }
});
