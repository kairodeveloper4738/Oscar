'use strict';

// Welcome, goodbye and autorole are separate features.
// Run with: node tests/greetingSeparation.test.js
//
// Covers: each channel shortcut switches on only its own feature, replies never
// mention the other feature, /test has one subcommand per feature, and a failing
// welcome message never stops the autorole.

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.OSCAR_TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-greeting-test-')), 'test.sqlite');

const db = require('../services/database');
const welcome = require('../services/welcome');
const testCommand = require('../commands/test');
const { ChannelType } = require('discord.js');
const { createApi } = require('../dashboard/api');

// Welcome and goodbye are chosen on the dashboard. This saves them the same way the dashboard does.
const api = createApi({ client: { guilds: { cache: new Map() } }, db });
function dashboardSave(guild, patch) {
    const result = api.saveSettings(guild, patch);
    assert.ok(!result.errors, (result.errors || []).join(' '));
    return result.settings;
}
const setWelcome = (guild, channel) => dashboardSave(guild, { welcome_channel_id: channel.id, welcome_enabled: true });
const setGoodbye = (guild, channel) => dashboardSave(guild, { goodbye_channel_id: channel.id, goodbye_enabled: true });

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// Discord ids are long numbers, and the dashboard only accepts those.
let nextChannelNumber = 100000000000000000n;
function fakeChannel(label) {
    const sent = [];
    const id = String(nextChannelNumber++);

    return {
        id,
        label,
        type: ChannelType.GuildText,
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        toString: () => `<#${id}>`,
        send: async payload => { sent.push(payload); return payload; },
        _sent: sent
    };
}

function fakeGuild(id, channels) {
    return {
        id,
        name: `Guild ${id}`,
        channels: { cache: new Map(channels.map(c => [c.id, c])) },
        members: { me: {} },
        roles: { cache: new Map() }
    };
}

function fakeMember(guild, id) {
    const user = {
        id,
        username: 'tester',
        bot: false,
        createdTimestamp: 1700000000000,
        displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
        toString: () => `<@${id}>`
    };

    return {
        id,
        guild,
        user,
        permissions: { has: () => true },
        roles: { cache: new Map() },
        toString: () => `<@${id}>`
    };
}

function fakeInteraction(guild, { channel, subcommand } = {}) {
    const replies = [];

    return {
        guild,
        member: fakeMember(guild, 'admin'),
        memberPermissions: { has: () => true },
        options: {
            getChannel: () => channel,
            getSubcommand: () => subcommand
        },
        reply: async payload => { replies.push(payload); return payload; },
        _replies: replies
    };
}

test('choosing only a goodbye channel turns goodbye on and leaves welcome off', async () => {
    const g = fakeChannel('g1');
    const guild = fakeGuild('s1', [g]);

    setGoodbye(guild, g);

    const cfg = db.guild('s1');
    assert.strictEqual(cfg.goodbye_channel_id, g.id);
    assert.ok(cfg.goodbye_enabled);
    assert.ok(!cfg.welcome_enabled);
    assert.ok(!cfg.welcome_channel_id);

    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u1')), true);
    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u2')), false);
    assert.strictEqual(g._sent.length, 1);
});

test('choosing only a welcome channel turns welcome on and leaves goodbye off', async () => {
    const w = fakeChannel('w1');
    const guild = fakeGuild('s2', [w]);

    setWelcome(guild, w);

    const cfg = db.guild('s2');
    assert.strictEqual(cfg.welcome_channel_id, w.id);
    assert.ok(cfg.welcome_enabled);
    assert.ok(!cfg.goodbye_enabled);
    assert.ok(!cfg.goodbye_channel_id);

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), true);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u2')), false);
    assert.strictEqual(w._sent.length, 1);
});

test('saving welcome settings never touches the goodbye settings', async () => {
    const c = fakeChannel('c1');
    const d = fakeChannel('d1');
    const guild = fakeGuild('s3', [c, d]);

    setGoodbye(guild, d);
    const before = db.guild('s3');
    dashboardSave(guild, { welcome_channel_id: c.id, welcome_enabled: true, welcome_message: 'Hi {user}' });
    const after = db.guild('s3');

    assert.strictEqual(after.goodbye_channel_id, before.goodbye_channel_id);
    assert.strictEqual(after.goodbye_enabled, before.goodbye_enabled);
    assert.strictEqual(after.goodbye_message, before.goodbye_message);
});

test('the dashboard refuses a channel that is not in the server', () => {
    const guild = fakeGuild('s3b', []);
    const result = api.saveSettings(guild, { welcome_channel_id: '123456789012345678' });
    assert.ok(result.errors && result.errors.length, 'unknown channel is rejected');
    assert.ok(!db.guild('s3b').welcome_channel_id);
});

test('switching one feature off does not affect the other', async () => {
    const w = fakeChannel('w4');
    const g = fakeChannel('g4');
    const guild = fakeGuild('s4', [w, g]);

    setWelcome(guild, w);
    setGoodbye(guild, g);

    db.setGuild('s4', 'goodbye_enabled', 0);

    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u1')), false);
    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u2')), true);

    db.setGuild('s4', 'goodbye_enabled', 1);
    db.setGuild('s4', 'welcome_enabled', 0);

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u3')), false);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u4')), true);
});

test('/test has one subcommand per feature and no shared group', () => {
    const json = testCommand.data.toJSON();
    const names = json.options.map(o => o.name).sort();

    assert.deepStrictEqual(names, ['goodbye', 'welcome']);
    assert.ok(json.options.every(o => o.type === 1), 'plain subcommands, not a group');
});

test('/test goodbye only uses the goodbye channel and /test welcome only the welcome channel', async () => {
    const g = fakeChannel('g5');
    const guild = fakeGuild('s5', [g]);

    setGoodbye(guild, g);

    const goodbye = fakeInteraction(guild, { subcommand: 'goodbye' });
    await testCommand.execute(goodbye);
    assert.strictEqual(g._sent.length, 1);
    assert.ok(/Sent a test goodbye message/.test(goodbye._replies[0].content));

    const welcomeRun = fakeInteraction(guild, { subcommand: 'welcome' });
    await testCommand.execute(welcomeRun);
    assert.strictEqual(g._sent.length, 1, 'welcome test must not post in the goodbye channel');
    assert.ok(welcomeRun._replies[0].content.includes('/welcome status'));
    assert.ok(!/goodbye/i.test(welcomeRun._replies[0].content));
});

test('autorole is its own service and the welcome service no longer owns it', () => {
    assert.strictEqual(welcome.applyAutorole, undefined);
    assert.strictEqual(typeof require('../services/autorole').apply, 'function');
});

test('a failing welcome message does not stop the autorole', async () => {
    const calls = [];
    const stub = (file, exports) => {
        const resolved = require.resolve(file);
        require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    };

    stub('../services/inviteTracker', { trackJoin: async () => null, findBotAdder: async () => null });
    stub('../services/welcome', { sendJoinMessage: async () => { throw new Error('welcome broke'); } });
    stub('../services/autorole', { apply: async () => { calls.push('autorole'); return true; } });
    stub('../utils/logger', { error: () => calls.push('logged'), warn: () => {}, info: () => {} });

    const event = require('../events/guildMemberAdd');
    const guild = fakeGuild('s6', []);

    await event.execute(fakeMember(guild, 'u1'));

    assert.ok(calls.includes('autorole'));
    assert.ok(calls.includes('logged'));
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
    process.exitCode = failed ? 1 : 0;
})();
