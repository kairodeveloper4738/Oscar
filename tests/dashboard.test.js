'use strict';

// What the dashboard may change for a server, and what it refuses.

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-dashboard-test-'));
process.env.DATA_DIR = dir;
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');

const { ChannelType } = require('discord.js');
const db = require('../services/database');
const { createApi, SETTINGS } = require('../dashboard/api');
const { escapeHtml, canManage } = require('../dashboard/server');

const CHANNEL = '300000000000000001';
const VOICE = '300000000000000002';
const CATEGORY = '300000000000000003';
const ROLE = '300000000000000004';
const OTHER_ROLE = '300000000000000005';
const GUILD = '300000000000000099';

const guild = {
    id: GUILD, name: 'Test', memberCount: 12, iconURL: () => null,
    channels: { cache: new Map([
        [CHANNEL, { id: CHANNEL, name: 'general', type: ChannelType.GuildText, rawPosition: 1 }],
        [VOICE, { id: VOICE, name: 'voice', type: ChannelType.GuildVoice, rawPosition: 2 }],
        [CATEGORY, { id: CATEGORY, name: 'Tickets', type: ChannelType.GuildCategory, rawPosition: 0 }]
    ]) },
    roles: { cache: new Map([
        [GUILD, { id: GUILD, name: '@everyone', position: 0 }],
        [ROLE, { id: ROLE, name: 'Support', position: 5, hexColor: '#ff0000', managed: false }],
        [OTHER_ROLE, { id: OTHER_ROLE, name: 'Helper', position: 3, hexColor: '#000000', managed: false }]
    ]) }
};
const api = createApi({ client: { guilds: { cache: new Map([[GUILD, guild]]) } }, db });

let passed = 0;
function test(name, fn) {
    try { fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { console.error(`  FAIL  ${name}\n        ${error.stack}`); process.exitCode = 1; }
}

test('channels are checked against the server', () => {
    assert.equal(api.saveSettings(guild, { welcome_channel_id: CHANNEL }).settings.welcome_channel_id, CHANNEL);
    assert.ok(api.saveSettings(guild, { welcome_channel_id: VOICE }).errors, 'a voice channel is not a text channel');
    assert.ok(api.saveSettings(guild, { welcome_channel_id: '999999999999999999' }).errors, 'a channel from another server');
    assert.ok(api.saveSettings(guild, { welcome_channel_id: 'general' }).errors, 'a name instead of an id');
    assert.equal(api.saveSettings(guild, { welcome_channel_id: '' }).settings.welcome_channel_id, '');
});

test('numbers are range-checked and the XP cooldown is stored in milliseconds', () => {
    assert.equal(api.saveSettings(guild, { starboard_threshold: 5 }).settings.starboard_threshold, 5);
    assert.ok(api.saveSettings(guild, { starboard_threshold: 101 }).errors);
    assert.ok(api.saveSettings(guild, { starboard_threshold: 5.5 }).errors);
    api.saveSettings(guild, { xp_cooldown: 90 });
    assert.equal(db.guild(GUILD).xp_cooldown, 90000);
    assert.equal(api.readSettings(GUILD).xp_cooldown, 90);
});

test('switches accept true, 1 and "true" and nothing else', () => {
    assert.equal(api.saveSettings(guild, { automod_enabled: true }).settings.automod_enabled, true);
    assert.equal(api.saveSettings(guild, { automod_enabled: false }).settings.automod_enabled, false);
    assert.equal(api.saveSettings(guild, { antispam_enabled: 'true' }).settings.antispam_enabled, true);
});

test('role lists only take roles from this server', () => {
    assert.deepEqual(api.saveSettings(guild, { ticket_staff_role_ids: [ROLE, OTHER_ROLE] }).settings.ticket_staff_role_ids, [ROLE, OTHER_ROLE]);
    assert.ok(api.saveSettings(guild, { ticket_staff_role_ids: ['111111111111111111'] }).errors);
});

test('one bad field saves nothing and unknown fields are ignored', () => {
    api.saveSettings(guild, { welcome_message: 'Hello {user}' });
    const result = api.saveSettings(guild, { welcome_message: 'Changed', starboard_threshold: 0 });
    assert.ok(result.errors);
    assert.equal(db.guild(GUILD).welcome_message, 'Hello {user}');
    assert.doesNotThrow(() => api.saveSettings(guild, { token: 'x', sql: 'drop table' }));
});

test('the pickers list text channels, categories and roles with names', () => {
    const meta = api.meta(guild);
    assert.deepEqual(meta.channels.map(c => c.name), ['general']);
    assert.deepEqual(meta.categories.map(c => c.name), ['Tickets']);
    assert.deepEqual(meta.roles.map(r => r.name), ['Support', 'Helper'], '@everyone is left out, highest role first');
});

test('blocked words and warning actions are saved as lists', () => {
    assert.deepEqual(api.saveBadWords(guild, { words: ['Spam', 'spam', 'scam'] }).words.sort(), ['scam', 'spam']);
    assert.deepEqual(api.saveBadWords(guild, { words: ['scam'] }).words, ['scam']);
    assert.ok(api.saveBadWords(guild, { words: ['x'] }).errors);
    assert.equal(api.saveWarnActions(guild, { actions: [{ threshold: 3, action: 'timeout', minutes: 60 }, { threshold: 5, action: 'kick' }] }).actions.length, 2);
    assert.ok(api.saveWarnActions(guild, { actions: [{ threshold: 3, action: 'ban' }, { threshold: 3, action: 'kick' }] }).errors, 'one action per warning count');
    assert.ok(api.saveWarnActions(guild, { actions: [{ threshold: 3, action: 'explode' }] }).errors);
});

test('auto roles are kept per target and limited to server roles', () => {
    assert.deepEqual(api.saveAutoroles(guild, { member: [ROLE], bot: [OTHER_ROLE] }).autoroles.member, [ROLE]);
    assert.ok(api.saveAutoroles(guild, { member: ['111111111111111111'] }).errors);
});

test('ticket settings check the log channel and the ticket category', () => {
    assert.ok(api.saveTicketSettings(guild, { log_channel_id: VOICE }).errors);
    assert.ok(api.saveTicketSettings(guild, { category_id: CHANNEL }).errors, 'a text channel is not a Discord category');
    const saved = api.saveTicketSettings(guild, { log_channel_id: CHANNEL, category_id: CATEGORY, max_open: 2, panel_title: 'Help', staffRoleIds: [ROLE] });
    assert.ok(!saved.errors, JSON.stringify(saved.errors));
    assert.equal(saved.tickets.settings.category_id, CATEGORY);
    assert.equal(saved.tickets.settings.max_open, 2);
    assert.deepEqual(saved.tickets.staffRoleIds, [ROLE]);
});

test('ticket categories can send tickets to a category and add staff roles, and are checked', () => {
    assert.ok(api.saveTicketTypes(guild, { types: [{ label: 'A', categoryId: CHANNEL }] }).errors);
    assert.ok(api.saveTicketTypes(guild, { types: [{ label: 'A', staffRoleIds: ['111111111111111111'] }] }).errors);
    const saved = api.saveTicketTypes(guild, { types: [{ label: 'Billing', categoryId: CATEGORY, staffRoleIds: [ROLE], questions: [{ label: 'Order number' }] }] });
    assert.ok(!saved.errors, JSON.stringify(saved.errors));
    assert.equal(saved.tickets.types[0].categoryId, CATEGORY);
    assert.equal(saved.tickets.types[0].tag, 'BI');
    assert.equal(api.resetTicketTypes(guild).tickets.types.length >= 4, true);
});

test('every dashboard setting has a rule, and helpers behave', () => {
    assert.ok(Object.keys(SETTINGS).length >= 20);
    assert.equal(escapeHtml('<script>&"\''), '&lt;script&gt;&amp;&quot;&#39;');
    assert.equal(canManage({ permissions: '32' }), true);
    assert.equal(canManage({ permissions: '8' }), true);
    assert.equal(canManage({ permissions: '0' }), false);
    assert.equal(canManage({}), false);
});

console.log(`\n${passed} passed`);
try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the database file locked until the process ends */ }
