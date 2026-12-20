'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFile = path.join(os.tmpdir(), `oscar-snipe-live-${process.pid}.sqlite`);
process.env.OSCAR_TEST_DB_PATH = dbFile;
let database = require('../services/database');
let live = require('../services/snipeLive');

(async () => {
    live._reset();
    const base = { guildId: 'persist-guild', channelId: 'persist-channel', id: 'message-1', url: 'https://discord.com/channels/g/message-1' };
    assert.equal(live.recordEdit({ ...base, content: 'old', author: { id: 'user-1' } }, { ...base, content: 'new', author: { id: 'user-1' } }), true);
    assert.equal(live.recordReactionRemove({ message: base, emoji: { name: 'wave' } }, { id: 'user-2' }), true);
    assert.equal(live.get('edit', 'persist-channel')[0].after, 'new');
    database.db.close();
    delete require.cache[require.resolve('../services/snipeLive')];
    delete require.cache[require.resolve('../services/database')];
    database = require('../services/database');
    live = require('../services/snipeLive');
    assert.equal(live.get('edit', 'persist-channel')[0].before, 'old');
    assert.equal(live.get('reaction', 'persist-channel')[0].emoji, 'wave');
    live.sweep(Date.now() + live.RETENTION_MS + 1);
    assert.equal(live.get('edit', 'persist-channel').length, 0);
    console.log('Persistent edit/reaction snipe survives a simulated restart and expires correctly.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    try { database.db.close(); } catch {}
    for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbFile + suffix); } catch {} }
});
