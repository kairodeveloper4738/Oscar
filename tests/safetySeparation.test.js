'use strict';

// Honeypot and safety switches that used to be bundled.
// Run with: node tests/safetySeparation.test.js
//
// Covers: join/leave/message/role logs and GIF/sticker/attachment limits each have
// their own switch (and old servers keep their current behaviour), the honeypot has
// its own emojis and its own log channel, and honeypot text carries no stray emoji.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-safety-test-'));
process.env.DATA_DIR = dir;

const paths = require('../safety/src/utils/paths');
const store = require('../safety/src/utils/store');
const emojis = require('../safety/src/utils/emojis');
const ui = require('../safety/src/modules/honeypot/ui');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('log switches are separate and on by default', () => {
    const s = store.guild('fresh');
    for (const k of ['logJoins', 'logLeaves', 'logMessages', 'logRoles']) assert.strictEqual(s[k], true, k);
    assert.strictEqual(s.eventLogs, undefined);
});

test('media switches are separate and on by default', () => {
    const s = store.guild('fresh2');
    for (const k of ['antiGif', 'antiSticker', 'antiAttachment']) assert.strictEqual(s[k], true, k);
    assert.strictEqual(s.antiMedia, undefined);
});

test('one log switch can be off while the others stay on', () => {
    const s = store.guild('mixed');
    s.logLeaves = false;
    assert.strictEqual(s.logJoins, true);
    assert.strictEqual(store.guild('mixed').logLeaves, false);
});

test('old saved servers keep their behaviour when the switches are split', () => {
    const file = path.join(paths.DATA_DIR, 'db.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
        _eventLogsOn: true,
        guilds: {
            off: { eventLogs: false, antiMedia: false },
            on: { eventLogs: true, antiMedia: true }
        }
    }));

    store.load();

    const off = store.guild('off');
    assert.deepStrictEqual([off.logJoins, off.logLeaves, off.logMessages, off.logRoles], [false, false, false, false]);
    assert.deepStrictEqual([off.antiGif, off.antiSticker, off.antiAttachment], [false, false, false]);
    assert.strictEqual(off.eventLogs, undefined);

    const on = store.guild('on');
    assert.deepStrictEqual([on.logJoins, on.logLeaves, on.logMessages, on.logRoles], [true, true, true, true]);
    assert.deepStrictEqual([on.antiGif, on.antiSticker, on.antiAttachment], [true, true, true]);
});

test('honeypot has its own log channel that defaults to nothing', () => {
    assert.strictEqual(store.guild('hp').honeypotLogChannelId, null);
});

test('the honeypot emoji PNGs exist, are 128x128 PNGs and are registered in the app emoji manifest', () => {
    for (const name of ['oscar_hp_trap', 'oscar_hp_done', 'oscar_hp_fail']) {
        const file = path.join(__dirname, '..', 'assets', 'emojis', `${name}.png`);
        const buf = fs.readFileSync(file);
        assert.strictEqual(buf.readUInt32BE(16), 128, `${name} width`);
        assert.strictEqual(buf.readUInt32BE(20), 128, `${name} height`);
        assert.ok(buf.length < 256 * 1024, `${name} under Discord's size limit`);
        assert.ok(emojis.EMOJI_NAMES.includes(name), `${name} is included in the application emoji manifest`);
    }
});

test('honeypot panel remains readable before application emojis are synced', () => {
    const payload = ui.buildPanel({ honeypotPurgeMinutes: 10, honeypotTimeoutHours: 24 });
    const json = JSON.stringify(payload.components[0].toJSON());

    assert.ok(!json.includes('⚠️') && !json.includes('🛡️') && !json.includes('ℹ️'));
    assert.ok(json.includes('HONEYPOT SAFETY CHANNEL'));
    assert.ok(json.includes('Why am I seeing this?'));
    assert.ok(json.includes('10 minutes') && json.includes('24-hour'));
});

(async () => {
    let failed = 0;

    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok  ${name}`);
        } catch (error) {
            failed++;
            console.error(`  FAIL  ${name}\n        ${error.message}`);
        }
    }

    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    store.flush();
    process.exitCode = failed ? 1 : 0;
})();
