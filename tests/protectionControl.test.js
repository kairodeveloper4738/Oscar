const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-control-test-'));
process.env.DATA_DIR = dir;
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');

const store = require('../safety/src/utils/store');
store.load();
const command = require('../safety/src/commands/safety');
const messageCreate = require('../safety/src/events/messageCreate');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const guild = { id: 'G1', ownerId: 'U1', name: 'Test', channels: { cache: new Map() }, members: { fetch: async () => null } };

function fake(extra = {}) {
    const out = { replies: [], updates: [] };
    return Object.assign({
        guild,
        user: { id: 'U1' },
        memberPermissions: { has: () => true },
        reply(payload) { out.replies.push(payload); return Promise.resolve(); },
        update(payload) { out.updates.push(payload); return Promise.resolve(); },
        out
    }, extra);
}

function slash(sub, values = {}) {
    return fake({
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => sub,
            getString: name => values[name],
            getBoolean: name => values[name]
        }
    });
}

// a message from a normal member posting a Discord invite
function inviteMessage(channelId) {
    const calls = { deleted: 0 };
    const message = {
        guild,
        author: { id: 'U5', bot: false, toString: () => '<@U5>' },
        system: false,
        webhookId: null,
        content: 'join discord.gg/abcdef',
        channelId,
        channel: { id: channelId, isThread: () => false, send: async () => null },
        member: { permissions: { has: () => false }, roles: { cache: new Map() }, timeout: async () => {} },
        stickers: new Map(),
        attachments: new Map(),
        delete: async () => { calls.deleted += 1; }
    };
    return { message, calls };
}

(async () => {
    const s = store.guild('G1');

    await test('a new server is protected straight away; link blocking and anti-nuke stay opt-in', () => {
        assert.strictEqual(s.protection, true);
        assert.strictEqual(s.antiInvite, true);
        assert.strictEqual(s.antiScam, true);
        assert.strictEqual(s.antiLink, false, 'blocking every link is a policy choice');
        assert.strictEqual(s.antiNuke, false, 'needs trusted users chosen first');
        assert.deepStrictEqual(s.enforceChannelIds, []);
    });

    await test('a new server removes invite links with no setup', async () => {
        const { message, calls } = inviteMessage('C1');
        await messageCreate.execute(message);
        assert.strictEqual(calls.deleted, 1);
    });

    await test('/safety master can pause enforcement and resume it, keeping the individual rules', async () => {
        await command.execute(slash('master', { enabled: false }));
        assert.strictEqual(s.protection, false);
        const paused = inviteMessage('C1');
        await messageCreate.execute(paused.message);
        assert.strictEqual(paused.calls.deleted, 0);

        await command.execute(slash('master', { enabled: true }));
        assert.strictEqual(s.protection, true);
        const { message, calls } = inviteMessage('C1');
        await messageCreate.execute(message);
        assert.strictEqual(calls.deleted, 1);
    });

    await test('presets set the rule group and switch the master on', async () => {
        await command.execute(slash('preset', { level: 'light' }));
        assert.strictEqual(s.protection, true);
        assert.deepStrictEqual(['antiInvite', 'antiScam'].map(k => s[k]), [true, true]);
        assert.deepStrictEqual(['antiLink', 'antiSpam', 'antiCaps', 'antiRaid'].map(k => s[k]), [false, false, false, false]);
        await command.execute(slash('preset', { level: 'strict' }));
        assert.ok(s.antiCaps && s.antiLink && s.antiRaid);
        await command.execute(slash('preset', { level: 'off' }));
        assert.strictEqual(s.protection, false);
        assert.ok(s.antiCaps, 'turning off keeps the rule settings');
    });

    await test('channel scope limits auto-mod to the chosen channels', async () => {
        await command.execute(slash('master', { enabled: true }));
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:enforce:add:U1', values: ['C2'] }));
        assert.deepStrictEqual(s.enforceChannelIds, ['C2']);

        const elsewhere = inviteMessage('C1');
        await messageCreate.execute(elsewhere.message);
        assert.strictEqual(elsewhere.calls.deleted, 0);

        const inside = inviteMessage('C2');
        await messageCreate.execute(inside.message);
        assert.strictEqual(inside.calls.deleted, 1);

        await command.execute(slash('enforcechannels', { action: 'clear' }));
        assert.deepStrictEqual(s.enforceChannelIds, []);
    });

    console.log(`\n${passed}/${passed} passed`);
    process.exit(0);
})().catch(error => {
    console.error(error);
    process.exit(1);
});
