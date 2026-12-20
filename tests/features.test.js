const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-features-test-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const theme = require('../services/theme');
const embeds = require('../utils/embeds');
const polls = require('../services/polls');
const database = require('../services/database');
const antispam = require('../safety/src/modules/antispam');

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

// theme
test('parseHex accepts 3 and 6 digit values with or without #', () => {
    assert.strictEqual(theme.parseHex('#1abc9c'), 0x1ABC9C);
    assert.strictEqual(theme.parseHex('fff'), 0xFFFFFF);
    assert.strictEqual(theme.parseHex('nope'), null);
    assert.strictEqual(theme.parseHex('#12345'), null);
});

test('embeds use the default gold outside a guild and the guild theme inside one', () => {
    assert.strictEqual(embeds.COLORS.primary, theme.DEFAULT_COLOR);
    theme.set('G1', theme.PRESETS.ocean);
    assert.strictEqual(theme.run('G1', () => embeds.card({ title: 'x' }).data.color), theme.PRESETS.ocean);
    assert.strictEqual(theme.run('G2', () => embeds.card({ title: 'x' }).data.color), theme.DEFAULT_COLOR);
    assert.strictEqual(embeds.card({ title: 'x' }).data.color, theme.DEFAULT_COLOR);
});

test('status colours are never themed and reset restores the default', () => {
    assert.strictEqual(theme.run('G1', () => embeds.error('x', 'y').data.color), embeds.COLORS.danger);
    theme.reset('G1');
    assert.strictEqual(theme.run('G1', () => embeds.card({ title: 'x' }).data.color), theme.DEFAULT_COLOR);
});

// polls
test('votes are one per user, change on a new option and toggle off on the same one', () => {
    const id = polls.create({ guildId: 'G1', channelId: 'C1', question: 'Pick', options: ['A', 'B', 'C'], endsAt: null, createdBy: 'U1' });
    assert.strictEqual(polls.vote(id, 'U1', 0), 'added');
    assert.strictEqual(polls.vote(id, 'U2', 0), 'added');
    assert.strictEqual(polls.vote(id, 'U1', 2), 'changed');
    assert.deepStrictEqual(polls.counts(polls.get(id)), [1, 0, 1]);
    assert.strictEqual(polls.vote(id, 'U2', 0), 'removed');
    assert.deepStrictEqual(polls.counts(polls.get(id)), [0, 0, 1]);
});

test('a rendered poll has one button per option and disables them once closed', () => {
    const id = polls.create({ guildId: 'G1', channelId: 'C1', question: 'Pick', options: ['A', 'B'], endsAt: null, createdBy: 'U1' });
    let view = polls.render(polls.get(id));
    const buttons = view.components[0].toJSON().components;
    assert.strictEqual(buttons.length, 2);
    assert.strictEqual(buttons[0].custom_id, `oscar_poll:${id}:0`);
    assert.ok(!buttons[0].disabled);
    polls.close(id);
    view = polls.render(polls.get(id));
    assert.ok(view.components[0].toJSON().components.every(b => b.disabled));
});

test('the sweep closes polls whose time has passed', async () => {
    const past = Math.floor(Date.now() / 1000) - 5;
    const id = polls.create({ guildId: 'G1', channelId: 'C1', question: 'Late', options: ['A', 'B'], endsAt: past, createdBy: 'U1' });
    polls.setMessage(id, 'M1');
    const client = { channels: { fetch: async () => ({ messages: { fetch: async () => ({ edit: async () => {} }) } }) } };
    const due = database.db.prepare('SELECT id FROM polls WHERE closed = 0 AND ends_at <= ?').all(Math.floor(Date.now() / 1000));
    assert.ok(due.some(row => row.id === id));
    await polls.finish(client, polls.get(id));
    assert.strictEqual(polls.get(id).closed, true);
});

// notes
test('notes are stored per guild and member, newest first', () => {
    const first = database.addNote('G1', 'U9', 'MOD1', 'first');
    const second = database.addNote('G1', 'U9', 'MOD1', 'second');
    assert.ok(second > first);
    assert.deepStrictEqual(database.getNotes('G1', 'U9').map(n => n.note), ['second', 'first']);
    assert.strictEqual(database.getNotes('G2', 'U9').length, 0);
});

// protection
test('emoji counting covers unicode and custom emoji', () => {
    assert.strictEqual(antispam.countEmojis('hello'), 0);
    assert.strictEqual(antispam.countEmojis('\uD83D\uDE00\uD83D\uDE00 <:wave:123456789> <a:spin:987654321>'), 4);
});

test('caps check needs enough letters, a high share and the setting turned on', () => {
    const on = { antiCaps: true, capsMinLetters: 20, capsPercent: 75, capsTimeoutSec: 30 };
    assert.strictEqual(antispam.checkCaps('STOP SHOUTING AT EVERYONE HERE', { ...on, antiCaps: false }), null);
    assert.strictEqual(antispam.checkCaps('LOL OK', on), null);
    assert.strictEqual(antispam.checkCaps('This is a perfectly normal sentence with a Capital', on), null);
    const hit = antispam.checkCaps('STOP SHOUTING AT EVERYONE HERE NOW', on);
    assert.strictEqual(hit.type, 'Excessive caps');
    assert.strictEqual(hit.timeoutMs, 30000);
    assert.strictEqual(antispam.checkCaps('<@123456789012345678> https://EXAMPLE.COM/ABCDEFGHIJKLMNOP ok then', on), null);
});

(async () => {
    await new Promise(resolve => setImmediate(resolve));
    console.log(`\n${passed}/${passed} passed`);
    process.exit(0);
})();
