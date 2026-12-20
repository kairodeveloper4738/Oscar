'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-member-features-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
const tempRoles = require('../services/tempRoles');
const memberPrefs = require('../services/memberPrefs');
const quietHours = require('../services/quietHours');
const timeCapsules = require('../services/timeCapsules');
const featureSettings = require('../services/featureSettings');
const commandUsage = require('../services/commandUsage');
const badWords = require('../services/badWords');
const afk = require('../services/afk');
const meUI = require('../services/meUI');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { process.exitCode = 1; console.error(`  FAIL  ${name}\n        ${error.stack}`); }
}

function fakeMember(guildId, id, roleIds = []) {
    const roles = new Collection(roleIds.map(r => [r, { id: r }]));
    return {
        id, guild: { id: guildId },
        roles: {
            cache: roles,
            add: async role => { roles.set(role.id, role); },
            remove: async role => { roles.delete(role.id); }
        }
    };
}

function fakeClient(guildId, { members = new Map(), roles = new Map(), channels = new Map() } = {}) {
    const guild = {
        id: guildId, name: 'Test Guild',
        members: { me: { id: 'bot' }, fetch: async id => members.get(id) ?? Promise.reject(new Error('Unknown Member')) },
        roles: { cache: new Collection([...roles]) },
        channels: { cache: new Collection([...channels]) }
    };
    return { guilds: { cache: new Collection([[guildId, guild]]) }, guild };
}

(async () => {
    await test('a temporary role is given, recorded and removed when its time is up', async () => {
        const role = { id: 'r1' };
        const member = fakeMember('g1', 'u1');
        const result = await tempRoles.grant(member, role, { durationMs: 2 * HOUR, grantedBy: 'staff', now: NOW });

        assert.strictEqual(result.hadBefore, false);
        assert.ok(member.roles.cache.has('r1'));
        assert.strictEqual(tempRoles.get('g1', 'u1', 'r1').expires_at, NOW + 2 * HOUR);

        const client = fakeClient('g1', { members: new Map([['u1', member]]), roles: new Map([['r1', role]]) });
        await tempRoles.tick(client, NOW + HOUR);
        assert.ok(member.roles.cache.has('r1'), 'still has it before the end');

        await tempRoles.tick(client, NOW + 3 * HOUR);
        assert.ok(!member.roles.cache.has('r1'), 'removed after the end');
        assert.strictEqual(tempRoles.get('g1', 'u1', 'r1'), null);
    });

    await test('a role the member already had for good is not taken away', async () => {
        const role = { id: 'r2' };
        const member = fakeMember('g1', 'u2', ['r2']);
        const result = await tempRoles.grant(member, role, { durationMs: HOUR, now: NOW });
        assert.strictEqual(result.hadBefore, true);

        // Giving it again must not forget that they had it first.
        const again = await tempRoles.grant(member, role, { durationMs: 5 * HOUR, now: NOW + 1000 });
        assert.strictEqual(again.hadBefore, true);
        assert.strictEqual(again.changed, true);

        const client = fakeClient('g1', { members: new Map([['u2', member]]), roles: new Map([['r2', role]]) });
        await tempRoles.tick(client, NOW + 6 * HOUR);
        assert.ok(member.roles.cache.has('r2'));
        assert.strictEqual(tempRoles.get('g1', 'u2', 'r2'), null, 'the grant is cleared');
    });

    await test('extending, listing and cleaning up after members and roles that are gone', async () => {
        const role = { id: 'r3' };
        const stay = fakeMember('g2', 'a', []);
        await tempRoles.grant(stay, role, { durationMs: HOUR, now: NOW });
        await tempRoles.grant(fakeMember('g2', 'left', []), role, { durationMs: HOUR, now: NOW });
        await tempRoles.grant(fakeMember('g2', 'gone-role', []), { id: 'deleted' }, { durationMs: HOUR, now: NOW });

        assert.strictEqual(tempRoles.extend('g2', 'a', 'r3', 2 * HOUR), NOW + 3 * HOUR);
        assert.strictEqual(tempRoles.extend('g2', 'nobody', 'r3', HOUR), null);
        assert.strictEqual(tempRoles.list('g2').length, 3);
        assert.strictEqual(tempRoles.list('g2', { userId: 'a' }).length, 1);

        const client = fakeClient('g2', { members: new Map([['a', stay]]), roles: new Map([['r3', role]]) });
        await tempRoles.tick(client, NOW + 4 * HOUR);
        assert.strictEqual(tempRoles.count('g2'), 0, 'rows for a member who left and a deleted role are dropped');
    });

    await test('a role that cannot be removed is retried, then given up on', async () => {
        const role = { id: 'r4' };
        const member = fakeMember('g3', 'u', []);
        member.roles.remove = async () => { throw new Error('Missing Permissions'); };
        await tempRoles.grant(member, role, { durationMs: HOUR, now: NOW });

        const client = fakeClient('g3', { members: new Map([['u', member]]), roles: new Map([['r4', role]]) });
        for (let i = 0; i < 4; i++) await tempRoles.tick(client, NOW + 2 * HOUR);
        assert.ok(tempRoles.get('g3', 'u', 'r4'), 'still trying after a few failures');
        await tempRoles.tick(client, NOW + 2 * HOUR);
        assert.strictEqual(tempRoles.get('g3', 'u', 'r4'), null);
    });

    await test('durations are read and limited', () => {
        assert.strictEqual(tempRoles.parseLength('7d'), 7 * DAY);
        assert.strictEqual(tempRoles.parseLength('1d12h'), 36 * HOUR);
        assert.strictEqual(tempRoles.parseLength('366d'), null);
        assert.strictEqual(tempRoles.parseLength('soon'), null);
        assert.strictEqual(tempRoles.parseLength('0m'), null);
    });

    await test('time zones, clock times and DM choices are read and stored', () => {
        assert.strictEqual(memberPrefs.parseClock('23:30'), 23 * 60 + 30);
        assert.strictEqual(memberPrefs.parseClock('6'), 360);
        assert.strictEqual(memberPrefs.parseClock('24:00'), null);
        assert.strictEqual(memberPrefs.parseClock('noon'), null);
        assert.strictEqual(memberPrefs.formatClock(485), '08:05');
        assert.deepStrictEqual(memberPrefs.parseZone('+5:45'), { ok: true, tz: '+05:45' });
        assert.deepStrictEqual(memberPrefs.parseZone('-03'), { ok: true, tz: '-03:00' });
        assert.deepStrictEqual(memberPrefs.parseZone('Europe/London'), { ok: true, tz: 'Europe/London' });
        assert.strictEqual(memberPrefs.parseZone('Mars/Base').ok, false);
        assert.strictEqual(memberPrefs.parseZone('+25:00').ok, false);

        assert.strictEqual(memberPrefs.get('gp', 'u').dm_level, 'important');
        memberPrefs.set('gp', 'u', { dm_level: 'never' });
        assert.strictEqual(memberPrefs.allowsDm('gp', 'u', 'important'), false);
        memberPrefs.set('gp', 'u', { dm_level: 'important' });
        assert.strictEqual(memberPrefs.allowsDm('gp', 'u', 'important'), true);
        assert.strictEqual(memberPrefs.allowsDm('gp', 'u', 'everything'), false);
    });

    await test('quiet hours work across midnight, in other time zones, and give the end time', () => {
        // 12:00 UTC is 12:00 in London in January and 17:45 in Kathmandu.
        assert.strictEqual(quietHours.localMinutes('Europe/London', NOW), 12 * 60);
        assert.strictEqual(quietHours.localMinutes('+05:45', NOW), 17 * 60 + 45);
        assert.strictEqual(quietHours.localMinutes('-03:00', NOW), 9 * 60);

        const night = { quiet_start: 22 * 60, quiet_end: 8 * 60, tz: '+00:00' };
        assert.strictEqual(quietHours.isQuiet(night, NOW), false);
        assert.strictEqual(quietHours.isQuiet(night, Date.UTC(2026, 0, 15, 23, 0)), true);
        assert.strictEqual(quietHours.isQuiet(night, Date.UTC(2026, 0, 16, 7, 59)), true);
        assert.strictEqual(quietHours.isQuiet(night, Date.UTC(2026, 0, 16, 8, 0)), false);
        assert.strictEqual(quietHours.endsAt(night, Date.UTC(2026, 0, 15, 23, 0)), Date.UTC(2026, 0, 16, 8, 0));

        const day = { quiet_start: 13 * 60, quiet_end: 15 * 60, tz: 'Europe/London' };
        assert.strictEqual(quietHours.isQuiet(day, Date.UTC(2026, 0, 15, 14, 0)), true);
        assert.strictEqual(quietHours.isQuiet({ quiet_start: null, quiet_end: null }, NOW), false);
        assert.strictEqual(quietHours.isQuiet({ quiet_start: 600, quiet_end: 600, tz: null }, NOW), false);
    });

    await test('a mention during quiet hours gets a note, and AFK plus quiet hours gets one combined note', async () => {
        const now = Date.now();
        const local = quietHours.localMinutes('+00:00', now);
        const start = (local + 1430) % 1440;      // began 10 minutes ago
        const end = (local + 60) % 1440;          // ends in an hour

        memberPrefs.set('gq', 'quietuser', { quiet_start: start, quiet_end: end, tz: '+00:00' });
        memberPrefs.set('gq', 'both', { quiet_start: start, quiet_end: end, tz: '+00:00' });
        database.setAfk('gq', 'both', { message: 'lunch', startedAt: now - 60000, baseNickname: 'both', hadNickname: false });

        const sent = [];
        const users = new Collection([
            ['quietuser', { id: 'quietuser', username: 'quietuser', bot: false }],
            ['both', { id: 'both', username: 'both', bot: false }],
            ['plain', { id: 'plain', username: 'plain', bot: false }]
        ]);
        const guild = { id: 'gq', members: { cache: new Collection(), fetch: async () => null } };
        await afk.handleMessage({
            guild, author: { id: 'sender' }, member: null, mentions: { users },
            channel: { send: async p => { sent.push(p); } }
        });

        assert.strictEqual(sent.length, 1);
        const text = sent[0].embeds.map(e => e.data.description);
        assert.strictEqual(text.length, 2, 'one note for each person who has something to say, none for the plain member');
        assert.ok(text.some(t => /in quiet hours until <t:\d+:t>\./.test(t) && !/AFK/.test(t)));
        assert.ok(text.some(t => /is AFK: lunch/.test(t) && /Also in quiet hours/.test(t)));

        featureSettings.setEnabled('gq', quietHours.FEATURE, false);
        assert.strictEqual(quietHours.noteFor('gq', 'quietuser', now), null, 'staff can turn the note off');
    });

    await test('time capsules are checked, saved, posted when due and kept short of a failure', async () => {
        const g = 'gc';
        const make = (extra = {}) => timeCapsules.create({ guildId: g, userId: 'm', channelId: 'c1', content: 'hello future', when: '30d', now: NOW, ...extra });

        assert.strictEqual(make({ content: '   ' }).reason, 'empty');
        assert.strictEqual(make({ content: 'x'.repeat(1501) }).reason, 'long');
        assert.strictEqual(make({ when: '2h' }).reason, 'soon');
        assert.strictEqual(make({ when: '800d' }).reason, 'far');
        assert.strictEqual(make({ when: 'someday' }).reason, 'when');

        badWords.add(g, 'heck');
        assert.strictEqual(make({ content: 'what the heck' }).reason, 'filtered');

        const first = make();
        assert.ok(first.ok);
        assert.strictEqual(first.postAt, NOW + 30 * DAY);
        make(); make();
        assert.strictEqual(make().reason, 'limit');

        // A capsule can be cancelled only by its author.
        assert.strictEqual(timeCapsules.cancel(first.id, g, 'someone-else'), false);
        assert.strictEqual(timeCapsules.cancel(first.id, g, 'm'), true);

        const posted = [];
        const channel = {
            id: 'c1', isTextBased: () => true,
            permissionsFor: () => ({ has: () => true }),
            send: async p => { posted.push(p); }
        };
        const member = { id: 'm' };
        const client = fakeClient(g, { members: new Map([['m', member]]), channels: new Map([['c1', channel]]) });

        await timeCapsules.tick(client, NOW + 29 * DAY);
        assert.strictEqual(posted.length, 0, 'not yet');
        await timeCapsules.tick(client, NOW + 31 * DAY);
        assert.strictEqual(posted.length, 2);
        assert.match(posted[0].embeds[0].data.description, /hello future/);
        assert.match(posted[0].embeds[0].data.description, /<@m>/);
        assert.deepStrictEqual(posted[0].allowedMentions, { parse: [] }, 'a capsule can never ping anyone');
        assert.strictEqual(timeCapsules.listFor(g, 'm').length, 0, 'the text is gone once it is posted');
    });

    await test('a capsule whose channel is gone tells the author once and is dropped after 30 days', async () => {
        const g = 'gd';
        const dms = [];
        const member = { id: 'm', send: async text => { dms.push(text); } };
        const client = fakeClient(g, { members: new Map([['m', member]]) });

        const made = timeCapsules.create({ guildId: g, userId: 'm', channelId: 'gone', content: 'note', when: '2d', now: NOW });
        await timeCapsules.tick(client, NOW + 3 * DAY);
        await timeCapsules.tick(client, NOW + 4 * DAY);
        assert.strictEqual(dms.length, 1, 'only one DM');
        assert.ok(timeCapsules.get(made.id));

        await timeCapsules.tick(client, NOW + 40 * DAY);
        assert.strictEqual(timeCapsules.get(made.id), null);
    });

    await test('/me saves quiet hours and DM choices, creates and cancels capsules, and deletes everything', async () => {
        const guild = { id: 'gm', name: 'Me Guild' };
        const user = { id: 'member' };
        const replies = [];
        const make = (customId, extra = {}) => ({
            customId, guild, user, channelId: 'chan',
            isMessageComponent: () => true, isFromMessage: () => true,
            reply: async p => { replies.push(p); },
            update: async p => { replies.push(p); },
            showModal: async m => { replies.push({ modal: m.data.custom_id }); },
            ...extra
        });
        const fields = values => ({ getTextInputValue: key => values[key] ?? '' });

        await meUI.handle(make('oscar_me:quiet'));
        assert.strictEqual(replies.pop().modal, 'oscar_me:quietform');

        await meUI.handle(make('oscar_me:quietform', { fields: fields({ start: '23:00', end: '07:30', zone: '+05:45' }) }));
        assert.deepStrictEqual(
            [memberPrefs.get('gm', 'member').quiet_start, memberPrefs.get('gm', 'member').quiet_end, memberPrefs.get('gm', 'member').tz],
            [23 * 60, 7 * 60 + 30, '+05:45']
        );
        assert.match(replies.pop().content, /Quiet hours saved/);

        await meUI.handle(make('oscar_me:quietform', { fields: fields({ start: '25:00', end: '07:30', zone: '' }) }));
        assert.match(replies.pop().content, /24 hour times/);

        await meUI.handle(make('oscar_me:dm', { values: ['never'] }));
        assert.strictEqual(memberPrefs.get('gm', 'member').dm_level, 'never');

        await meUI.handle(make('oscar_me:capform:chan', { fields: fields({ when: '30d', text: 'see you later' }) }));
        assert.match(replies.pop().content, /Your capsule is saved/);
        assert.strictEqual(timeCapsules.listFor('gm', 'member')[0].channel_id, 'chan');

        const id = timeCapsules.listFor('gm', 'member')[0].id;
        await meUI.handle(make('oscar_me:capcancel', { values: [String(id)] }));
        assert.match(replies.pop().content, /cancelled/);

        await meUI.handle(make('oscar_me:capform:chan', { fields: fields({ when: '30d', text: 'again' }) }));
        replies.length = 0;
        await meUI.handle(make('oscar_me:wipeyes'));
        assert.match(replies.pop().content, /1 capsule cancelled, 0 feedback entries removed/);
        assert.strictEqual(timeCapsules.listFor('gm', 'member').length, 0);
        assert.strictEqual(memberPrefs.get('gm', 'member').dm_level, 'important', 'preferences are back to the defaults');

        const data = memberPrefs.exportData('gm', 'member');
        assert.deepStrictEqual([data.preferences, data.timeCapsules.length, data.feedback.length], [null, 0, 0]);
    });

    await test('/me hides the controls for a feature staff turned off', () => {
        const guild = { id: 'gh', name: 'Hidden' };
        featureSettings.setEnabled('gh', timeCapsules.FEATURE, false);
        featureSettings.setEnabled('gh', quietHours.FEATURE, false);

        const buttons = meUI.home(guild, { id: 'u' }).components.flatMap(r => r.toJSON().components.map(c => c.label));
        assert.deepStrictEqual(buttons, ['Notifications', 'My data']);
    });

    await test('command usage counts per server and command, never per person', () => {
        commandUsage.record('gu', 'ban', 1000);
        commandUsage.record('gu', 'ban', 2000);
        commandUsage.record('gu', 'help', 3000);
        assert.strictEqual(commandUsage.flush(), 2);
        commandUsage.record('gu', 'ban', 4000);
        commandUsage.flush();

        const rows = database.db.prepare('SELECT * FROM command_usage WHERE guild_id=? ORDER BY command').all('gu');
        assert.deepStrictEqual(rows.map(r => [r.command, r.uses, r.last_used]), [['ban', 3, 4000], ['help', 1, 3000]]);
        assert.ok(!Object.keys(rows[0]).some(k => /user/.test(k)), 'no user column');
        assert.strictEqual(commandUsage.flush(), 0);
    });

    console.log(`\n${passed} passed`);
})();
