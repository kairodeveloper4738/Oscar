'use strict';

// Autorole, invite stats, edit/reaction snipe, prefix commands, counters,
// events, suggestions, applications and sticky messages.
// Run with: node tests/community.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, SnowflakeUtil, PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-community-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
const autorole = require('../services/autorole');
const invites = require('../services/invites');
const snipeLive = require('../services/snipeLive');
const prefixCommands = require('../services/prefixCommands');
const counters = require('../services/counters');
const events = require('../services/scheduledEvents');
const suggestions = require('../services/suggestions');
const apps = require('../services/applications');
const sticky = require('../services/sticky');
const leveling = require('../services/leveling');
const tempBans = require('../services/tempBans');
const responder = require('../services/autoResponder');
const reputation = require('../services/reputation');
const embedBuilder = require('../services/embedBuilder');
const ticketSystem = require('../utils/ticketSystem');
const ticketInactivity = require('../services/ticketInactivity');
const ticketFeedback = require('../services/ticketFeedback');
const temp = require('../services/tempChannels');
const tempUI = require('../services/tempChannelsUI');
const badWordsService = require('../services/badWords');
const { parseDuration, formatDuration } = require('../utils/duration');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

// Minimal Discord stand-ins

function fakeMember(id, { bot = false, roles = [] } = {}) {
    const cache = new Collection(roles.map(r => [r, { id: r }]));
    const added = [];
    return {
        id, user: { id, bot, username: `u${id}` },
        roles: { cache, add: async role => { added.push(role.id ?? role); cache.set(role.id ?? role, role); } },
        permissions: { has: () => false },
        _added: added
    };
}

function fakeRole(id) {
    return { id, name: `role${id}`, managed: false, position: 1, editable: true, comparePositionTo: () => -1 };
}

function fakeGuild(id, roleIds = []) {
    const me = { id: 'bot', permissions: { has: () => true }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } };
    const guild = {
        id, name: `Guild ${id}`, ownerId: 'owner', memberCount: 10,
        roles: { cache: new Collection(roleIds.map(r => [r, fakeRole(r)])) },
        members: { me, cache: new Collection(), fetch: async uid => guild._members.get(uid) ?? null },
        channels: { cache: new Collection() },
        _members: new Map()
    };
    return guild;
}

function fakeMessage({ guild, content, channelId = 'c1', authorId = 'u1', staff = true }) {
    const replies = [];
    return {
        guild, content, id: `m${Math.random()}`, author: { id: authorId, bot: false, username: authorId, displayAvatarURL: () => 'https://x/y.png' },
        member: { id: authorId, permissions: { has: () => staff }, roles: { cache: new Collection() } },
        mentions: { users: new Collection() },
        channel: { id: channelId, permissionsFor: () => ({ has: () => true }), isThread: () => false },
        client: { ws: { ping: 42 } },
        reply: async p => { replies.push(p); return p; },
        _replies: replies
    };
}

(async () => {
    // ---- schema ----
    await test('new tables exist and old data is untouched', () => {
        const names = database.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
        for (const t of ['auto_roles', 'counters', 'events', 'event_rsvps', 'app_types', 'app_submissions', 'suggestions', 'sticky_messages', 'invite_rewards']) {
            assert.ok(names.includes(t), t);
        }
        assert.ok(!names.includes('module_state'), 'the module switch table is gone');
    });

    // ---- autorole ----
    await test('autorole keeps members and bots apart and supports several roles', async () => {
        const guild = fakeGuild('g1', ['r1', 'r2', 'rb']);
        assert.strictEqual(autorole.add('g1', 'r1', 'member'), 'added');
        assert.strictEqual(autorole.add('g1', 'r2', 'member'), 'added');
        assert.strictEqual(autorole.add('g1', 'r1', 'member'), 'exists');
        assert.strictEqual(autorole.add('g1', 'rb', 'bot'), 'added');

        const human = fakeMember('h1'); human.guild = guild;
        const bot = fakeMember('b1', { bot: true }); bot.guild = guild;

        const hRoles = await autorole.apply(human);
        const bRoles = await autorole.apply(bot);
        assert.deepStrictEqual(hRoles.sort(), ['r1', 'r2']);
        assert.deepStrictEqual(bRoles, ['rb']);
    });

    await test('autorole is capped per target and can be removed', () => {
        for (let i = 0; i < 5; i++) autorole.add('g2', `x${i}`, 'member');
        assert.strictEqual(autorole.add('g2', 'x9', 'member'), 'full');
        assert.strictEqual(autorole.remove('g2', 'x0', 'member'), true);
        assert.strictEqual(autorole.add('g2', 'x9', 'member'), 'added');
        assert.strictEqual(autorole.clear('g2', 'member'), 5);
    });

    await test('the old single autorole column is migrated into the new table', () => {
        database.db.prepare("INSERT OR IGNORE INTO guild_config(guild_id) VALUES('legacy')").run();
        database.db.prepare("UPDATE guild_config SET autorole_id='old1' WHERE guild_id='legacy'").run();
        require('../services/schemaExtra')(database.db);
        assert.deepStrictEqual(autorole.list('legacy', 'member').map(r => r.role_id), ['old1']);
        assert.strictEqual(database.db.prepare("SELECT autorole_id FROM guild_config WHERE guild_id='legacy'").get().autorole_id, null);
    });

    // ---- invites ----
    await test('invite stats count joins, leaves and rejoins', () => {
        database.recordInviteJoin('gi', 'm1', 'inv', 'AAA');
        database.recordInviteJoin('gi', 'm2', 'inv', 'AAA');
        database.recordInviteJoin('gi', 'm3', 'inv', 'BBB');
        database.recordInviteJoin('gi', 'm4', 'other', 'CCC');
        assert.deepStrictEqual(invites.stats('gi', 'inv'), { joins: 3, left: 0, rejoins: 0, active: 3 });

        assert.strictEqual(invites.markLeft('gi', 'm2'), true);
        assert.strictEqual(invites.stats('gi', 'inv').active, 2);

        database.recordInviteJoin('gi', 'm2', 'inv', 'AAA'); // comes back
        const s = invites.stats('gi', 'inv');
        assert.strictEqual(s.active, 3);
        assert.strictEqual(s.rejoins, 1);
    });

    await test('invite leaderboard ranks by members still in the server', () => {
        invites.markLeft('gi', 'm1');
        invites.markLeft('gi', 'm3');
        const rows = invites.leaderboard('gi');
        // inv: 3 joined, 2 left, 1 still here. other: 1 joined, 1 here. Tie on members
        // still here is broken by total joins.
        assert.deepStrictEqual(rows.map(r => [r.user_id, r.active, r.joins, r.left]), [['inv', 1, 3, 2], ['other', 1, 1, 0]]);
        assert.strictEqual(invites.leaderboardSize('gi'), 2);
        assert.strictEqual(invites.inviterOf('gi', 'm4').inviter_id, 'other');
        assert.strictEqual(invites.codeStats('gi', 'AAA').inviter_id, 'inv');
    });

    await test('invite rewards give the role once the inviter has enough members', async () => {
        const guild = fakeGuild('gr', ['rew']);
        const inviter = fakeMember('boss'); inviter.guild = guild;
        guild._members.set('boss', inviter);

        assert.strictEqual(invites.addReward('gr', 2, 'rew'), 'saved');
        database.recordInviteJoin('gr', 'a', 'boss', 'Z');
        assert.deepStrictEqual(await invites.applyRewards(guild, 'boss'), []);
        database.recordInviteJoin('gr', 'b', 'boss', 'Z');
        assert.deepStrictEqual(await invites.applyRewards(guild, 'boss'), ['rew']);
        assert.deepStrictEqual(await invites.applyRewards(guild, 'boss'), [], 'not given twice');
        assert.strictEqual(invites.removeReward('gr', 2), true);
    });

    // ---- edit / reaction snipe ----
    await test('edit snipe records edits, ignores bots and no-op edits, and expires', () => {
        snipeLive._reset();
        const base = { guildId: 'g', channelId: 'c1', id: 'm', url: 'u' };
        assert.strictEqual(snipeLive.recordEdit({ ...base, content: 'a', author: { id: 'u1' } }, { ...base, content: 'b', author: { id: 'u1' } }, 1000), true);
        assert.strictEqual(snipeLive.recordEdit({ ...base, content: 'a', author: { id: 'u1' } }, { ...base, content: 'a', author: { id: 'u1' } }), false);
        assert.strictEqual(snipeLive.recordEdit({ ...base, content: 'a', author: { id: 'b', bot: true } }, { ...base, content: 'b', author: { id: 'b', bot: true } }), false);
        assert.strictEqual(snipeLive.recordEdit({ ...base, content: null, author: { id: 'u1' } }, { ...base, content: 'b', author: { id: 'u1' } }), false);

        assert.strictEqual(snipeLive.get('edit', 'c1', 1, 2000)[0].before, 'a');
        assert.strictEqual(snipeLive.get('edit', 'c1', 1, 1000 + snipeLive.RETENTION_MS + 1).length, 0);
    });

    await test('reaction snipe keeps a bounded history per channel', () => {
        snipeLive._reset();
        const msg = { guildId: 'g', channelId: 'c2', id: 'm', url: 'u' };
        for (let i = 0; i < 15; i++) {
            snipeLive.recordReactionRemove({ message: msg, emoji: { name: '👍' } }, { id: `u${i}` }, 5000 + i);
        }
        const list = snipeLive.get('reaction', 'c2', 99, 6000);
        assert.strictEqual(list.length, snipeLive.MAX_PER_CHANNEL);
        assert.strictEqual(list[0].userId, 'u14');
    });

    // ---- prefix commands ----
    await test('prefix commands answer to the default prefix and respect staff-only', async () => {
        snipeLive._reset();
        const guild = fakeGuild('gp');
        const ping = fakeMessage({ guild, content: '!ping', authorId: 'p1' });
        assert.strictEqual(await prefixCommands.handle(ping), true);
        assert.strictEqual(ping._replies[0].embeds[0].data.title, 'Pong');
        assert.strictEqual(ping._replies[0].embeds[0].data.fields[0].value, '42 ms');

        const plain = fakeMessage({ guild, content: 'hello', authorId: 'p2' });
        assert.strictEqual(await prefixCommands.handle(plain), false);
        assert.strictEqual(plain._replies.length, 0);

        const notStaff = fakeMessage({ guild, content: '!editsnipe', authorId: 'p3', staff: false });
        await prefixCommands.handle(notStaff);
        assert.strictEqual(notStaff._replies.length, 0, 'non-staff get no snipe output');
    });

    await test('.editsnipe and .reactionsnipe show recent activity in that channel only', async () => {
        snipeLive._reset();
        const guild = fakeGuild('gp2');
        const base = { guildId: 'gp2', channelId: 'c1', id: 'm', url: 'https://x' };
        snipeLive.recordEdit({ ...base, content: 'old text', author: { id: 'a1' } }, { ...base, content: 'new text', author: { id: 'a1' } });
        snipeLive.recordReactionRemove({ message: base, emoji: { name: '🔥' } }, { id: 'a2' });

        const es = fakeMessage({ guild, content: '.es', authorId: 's1' });
        await prefixCommands.handle(es);
        assert.ok(es._replies[0].embeds[0].data.description.includes('old text'));

        const rs = fakeMessage({ guild, content: '.rs', authorId: 's2' });
        await prefixCommands.handle(rs);
        assert.ok(rs._replies[0].embeds[0].data.description.includes('🔥'));

        const other = fakeMessage({ guild, content: '.es', authorId: 's3', channelId: 'c9' });
        await prefixCommands.handle(other);
        assert.strictEqual(other._replies[0].content, 'No recent edits in this channel.');
    });

    await test('choosing a prefix replaces the defaults', async () => {
        const guild = fakeGuild('gp3');
        database.setGuild('gp3', 'prefix', '!');
        assert.strictEqual(prefixCommands.getPrefix('gp3'), '!');
        const dot = fakeMessage({ guild, content: '.ping', authorId: 'q1' });
        assert.strictEqual(await prefixCommands.handle(dot), false);
        const question = fakeMessage({ guild, content: '?ping', authorId: 'q3' });
        assert.strictEqual(await prefixCommands.handle(question), false, 'a server that chose ! no longer answers to ?');
        const bang = fakeMessage({ guild, content: '!ping', authorId: 'q2' });
        assert.strictEqual(await prefixCommands.handle(bang), true);
        database.setGuild('gp3', 'prefix', null);
        assert.strictEqual(prefixCommands.getPrefix('gp3'), '!');
    });

    // ---- counters ----
    await test('counter names format the number and respect the length limit', () => {
        assert.strictEqual(counters.formatName('Members: {count}', 1204), 'Members: 1,204');
        assert.strictEqual(counters.formatName('x'.repeat(200) + '{count}', 5).length, 100);
    });

    await test('counters are stored once per channel and capped per server', () => {
        assert.strictEqual(counters.add('gc', 'ch1', 'members', 'Members: {count}'), 'added');
        assert.strictEqual(counters.add('gc', 'ch1', 'bots', 'Bots: {count}'), 'exists');
        for (let i = 2; i <= counters.MAX_PER_GUILD; i++) counters.add('gc', `ch${i}`, 'roles', 'Roles: {count}');
        assert.strictEqual(counters.add('gc', 'overflow', 'roles', 'Roles: {count}'), 'full');
        assert.strictEqual(counters.remove('ch1'), true);
    });

    await test('a counter renames its channel only when the number changed, and drops deleted channels', async () => {
        let renames = 0;
        const guild = fakeGuild('gc2');
        guild.memberCount = 42;
        const channel = { id: 'cc1', name: 'Members: 0', permissionsFor: () => ({ has: () => true }), setName: async n => { renames++; channel.name = n; } };
        guild.channels.cache.set('cc1', channel);
        counters.add('gc2', 'cc1', 'members', 'Members: {count}');
        counters.add('gc2', 'gone', 'members', 'Members: {count}');

        await counters.refreshGuild(guild);
        assert.strictEqual(channel.name, 'Members: 42');
        await counters.refreshGuild(guild);
        assert.strictEqual(renames, 1, 'no second rename for the same number');
        assert.strictEqual(counters.get('gone'), null, 'missing channel removed');
    });

    // ---- events ----
    await test('event times parse in the given time zone and reject bad input', () => {
        assert.strictEqual(new Date(events.parseWhen('2026-12-05 20:00', 345)).toISOString(), '2026-12-05T14:15:00.000Z');
        assert.strictEqual(events.parseWhen('2026-02-31 10:00'), null);
        assert.strictEqual(events.parseWhen('soon'), null);
        assert.strictEqual(events.parseWhen('1d12h', 0, 0), 36 * 3600 * 1000);
        assert.strictEqual(events.parseOffset('+05:45'), 345);
        assert.strictEqual(events.parseOffset('-8'), -480);
        assert.strictEqual(events.parseOffset('banana'), null);
    });

    await test('RSVP switches response and pressing the same button withdraws it', () => {
        const id = events.create({ guildId: 'ge', channelId: 'c', title: 'Night', startsAt: Date.now() + 3600e3, createdBy: 'u' });
        assert.strictEqual(events.rsvp(id, 'a', 'going'), 'going');
        assert.strictEqual(events.rsvp(id, 'b', 'maybe'), 'maybe');
        assert.deepStrictEqual(events.counts(id), { going: 1, maybe: 1, no: 0 });
        assert.strictEqual(events.rsvp(id, 'a', 'no'), 'no');
        assert.strictEqual(events.rsvp(id, 'a', 'no'), null);
        assert.deepStrictEqual(events.counts(id), { going: 0, maybe: 1, no: 0 });
    });

    await test('event reminders and start notices are sent once, even after a restart', async () => {
        const sent = [];
        const channel = { id: 'ec', send: async p => { sent.push(p.content); }, messages: { fetch: async () => null } };
        const client = { channels: { cache: new Map([['ec', channel]]), fetch: async () => channel } };

        const start = Date.now() + 20 * 60000;
        const id = events.create({ guildId: 'ge2', channelId: 'ec', title: 'Raid', startsAt: start, remindMinutes: 30, createdBy: 'u' });
        events.rsvp(id, 'goer', 'going');

        await events.tick(client, Date.now());
        assert.strictEqual(sent.length, 1);
        assert.ok(sent[0].includes('Reminder') && sent[0].includes('<@goer>'));

        await events.tick(client, Date.now());
        assert.strictEqual(sent.length, 1, 'no repeat reminder');

        await events.tick(client, start + 1000);
        assert.strictEqual(sent.length, 2);
        assert.ok(sent[1].includes('starting now'));
        assert.strictEqual(events.get(id).status, 'started');

        await events.tick(client, start + 2000);
        assert.strictEqual(sent.length, 2, 'start notice only once');
    });

    await test('an event the bot missed while offline is closed without a late announcement', async () => {
        const sent = [];
        const channel = { send: async p => { sent.push(p.content); }, messages: { fetch: async () => null } };
        const client = { channels: { cache: new Map([['ec2', channel]]), fetch: async () => channel } };
        const id = events.create({ guildId: 'ge3', channelId: 'ec2', title: 'Old', startsAt: Date.now() + 60000, createdBy: 'u' });
        await events.tick(client, Date.now() + 5 * 3600e3);
        assert.strictEqual(sent.length, 0);
        assert.strictEqual(events.get(id).status, 'started');
    });

    await test('closed events do not take RSVPs and cancelling is one-way', () => {
        const id = events.create({ guildId: 'ge4', channelId: 'c', title: 'X', startsAt: Date.now() + 3600e3, createdBy: 'u' });
        assert.strictEqual(events.cancel(id), true);
        assert.strictEqual(events.cancel(id), false);
        const msg = events.buildMessage(events.get(id));
        assert.ok(msg.components[0].components.every(b => b.data.disabled));
    });

    // ---- suggestions ----
    await test('suggestions allow one changeable vote per member and lock when decided', () => {
        const id = suggestions.create({ guildId: 'gs', channelId: 'c', userId: 'u', content: 'More cats' });
        assert.strictEqual(suggestions.vote(id, 'a', 1), 1);
        assert.strictEqual(suggestions.vote(id, 'b', -1), -1);
        assert.deepStrictEqual(suggestions.tally(id), { up: 1, down: 1 });
        assert.strictEqual(suggestions.vote(id, 'a', -1), -1);
        assert.deepStrictEqual(suggestions.tally(id), { up: 0, down: 2 });
        assert.strictEqual(suggestions.vote(id, 'a', -1), 0, 'same vote again withdraws');

        assert.strictEqual(suggestions.decide(id, 'approved', 'Good idea'), true);
        assert.strictEqual(suggestions.decide(id, 'denied'), false, 'cannot be decided twice');
        assert.ok(suggestions.buildMessage(suggestions.get(id)).components[0].components.every(b => b.data.disabled));
    });

    await test('suggestion posting has a cooldown per member', () => {
        assert.strictEqual(suggestions.cooldownLeft('gs2', 'u', 1000), 0);
        suggestions.markPosted('gs2', 'u', 1000);
        assert.ok(suggestions.cooldownLeft('gs2', 'u', 2000) > 0);
        assert.strictEqual(suggestions.cooldownLeft('gs2', 'u', 1000 + suggestions.COOLDOWN_MS), 0);
        assert.strictEqual(suggestions.cooldownLeft('gs2', 'other', 2000), 0);
    });

    // ---- applications ----
    await test('application questions are validated', () => {
        assert.deepStrictEqual(apps.parseQuestions('Age? | Why? |'), ['Age?', 'Why?']);
        assert.ok(apps.validateQuestions([]));
        assert.ok(apps.validateQuestions(['a', 'b', 'c', 'd', 'e', 'f']));
        assert.ok(apps.validateQuestions(['x'.repeat(46)]));
        assert.strictEqual(apps.validateQuestions(['Age?']), null);
    });

    await test('application types are unique per server and capped', () => {
        const id = apps.createType({ guildId: 'ga', name: 'Staff', questions: ['Why?'], reviewChannelId: 'rc' });
        assert.ok(Number.isInteger(Number(id)));
        assert.strictEqual(apps.createType({ guildId: 'ga', name: 'staff', questions: ['Why?'], reviewChannelId: 'rc' }), 'exists');
        for (let i = 1; i < apps.MAX_TYPES; i++) apps.createType({ guildId: 'ga', name: `T${i}`, questions: ['q'], reviewChannelId: 'rc' });
        assert.strictEqual(apps.createType({ guildId: 'ga', name: 'Extra', questions: ['q'], reviewChannelId: 'rc' }), 'full');
        assert.strictEqual(apps.deleteType('ga', 'T1'), true);
    });

    function fakeInteraction({ guild, customId, user = 'applicant', fields = {}, button = true, reviewer = false }) {
        const calls = { replies: [], updates: [], followUps: [], modals: [] };
        return {
            guild, guildId: guild.id, customId, user: { id: user }, calls,
            client: { users: { fetch: async () => ({ send: async () => { calls.dm = true; } }) } },
            member: { permissions: { has: () => reviewer }, roles: { cache: new Collection() }, guild },
            isButton: () => button, isModalSubmit: () => !button,
            fields: { getTextInputValue: id => fields[id] ?? '' },
            reply: async p => { calls.replies.push(p); },
            update: async p => { calls.updates.push(p); },
            followUp: async p => { calls.followUps.push(p); },
            showModal: async m => { calls.modals.push(m); }
        };
    }

    await test('the application flow: apply, submit, review, approve with a role', async () => {
        const guild = fakeGuild('gf', ['staffrole']);
        const posted = [];
        const reviewChannel = { id: 'rev', send: async p => { posted.push(p); return { id: 'msg1' }; } };
        guild.channels.cache.set('rev', reviewChannel);
        guild.channels.fetch = async id => guild.channels.cache.get(id);

        const typeId = Number(apps.createType({ guildId: 'gf', name: 'Mod', questions: ['Age?', 'Why?'], reviewChannelId: 'rev', acceptRoleId: 'staffrole' }));

        // Press Apply -> form opens
        const press = fakeInteraction({ guild, customId: `oscar_app:apply:${typeId}` });
        await apps.handle(press);
        assert.strictEqual(press.calls.modals.length, 1);

        // Submit the form
        const submitForm = fakeInteraction({ guild, customId: `oscar_app:form:${typeId}`, button: false, fields: { q0: '19', q1: 'I like helping' } });
        await apps.handle(submitForm);
        assert.strictEqual(posted.length, 1);
        const sub = apps.pendingFor('gf', typeId, 'applicant');
        assert.ok(sub);

        // A second application while one is pending is refused
        const again = fakeInteraction({ guild, customId: `oscar_app:apply:${typeId}` });
        await apps.handle(again);
        assert.strictEqual(again.calls.modals.length, 0);
        assert.ok(/already have/.test(again.calls.replies[0].content));

        // A normal member cannot approve
        const nope = fakeInteraction({ guild, customId: `oscar_app:approve:${sub.id}`, user: 'random' });
        await apps.handle(nope);
        assert.ok(/Only reviewers/.test(nope.calls.replies[0].content));
        assert.strictEqual(apps.getSubmission(sub.id).status, 'pending');

        // A reviewer approves, the applicant gets the role and a message
        const applicant = fakeMember('applicant'); applicant.guild = guild;
        guild._members.set('applicant', applicant);
        const ok = fakeInteraction({ guild, customId: `oscar_app:approve:${sub.id}`, user: 'rev1', reviewer: true });
        await apps.handle(ok);
        assert.strictEqual(apps.getSubmission(sub.id).status, 'approved');
        assert.deepStrictEqual(applicant._added, ['staffrole']);
        assert.strictEqual(ok.calls.dm, true);

        // Already reviewed
        const twice = fakeInteraction({ guild, customId: `oscar_app:approve:${sub.id}`, user: 'rev2', reviewer: true });
        await apps.handle(twice);
        assert.ok(/already been reviewed/.test(twice.calls.replies[0].content));

        // History
        assert.strictEqual(apps.history('gf', 'applicant')[0].status, 'approved');
    });

    await test('rejection asks for a reason and records it; closed forms refuse applicants', async () => {
        const guild = fakeGuild('gf2');
        const reviewChannel = { id: 'rev', send: async () => ({ id: 'm' }) };
        guild.channels.cache.set('rev', reviewChannel);
        guild.channels.fetch = async id => guild.channels.cache.get(id);
        const typeId = Number(apps.createType({ guildId: 'gf2', name: 'Helper', questions: ['Why?'], reviewChannelId: 'rev' }));

        await apps.handle(fakeInteraction({ guild, customId: `oscar_app:form:${typeId}`, button: false, fields: { q0: 'because' }, user: 'x1' }));
        const sub = apps.pendingFor('gf2', typeId, 'x1');

        const reject = fakeInteraction({ guild, customId: `oscar_app:reject:${sub.id}`, reviewer: true, user: 'r' });
        await apps.handle(reject);
        assert.strictEqual(reject.calls.modals.length, 1);

        const reason = fakeInteraction({ guild, customId: `oscar_app:reason:${sub.id}`, button: false, fields: { reason: 'Too new' }, reviewer: true, user: 'r' });
        await apps.handle(reason);
        const row = apps.getSubmission(sub.id);
        assert.strictEqual(row.status, 'rejected');
        assert.strictEqual(row.review_note, 'Too new');

        apps.setOpen(typeId, false);
        const closed = fakeInteraction({ guild, customId: `oscar_app:apply:${typeId}`, user: 'x2' });
        await apps.handle(closed);
        assert.ok(/closed/.test(closed.calls.replies[0].content));
    });

    await test('a submission that cannot be delivered to the review channel is not left pending', async () => {
        const guild = fakeGuild('gf3');
        guild.channels.cache.set('rev', { id: 'rev', send: async () => { throw new Error('Missing Access'); } });
        guild.channels.fetch = async id => guild.channels.cache.get(id);
        const typeId = Number(apps.createType({ guildId: 'gf3', name: 'Z', questions: ['Q'], reviewChannelId: 'rev' }));
        const form = fakeInteraction({ guild, customId: `oscar_app:form:${typeId}`, button: false, fields: { q0: 'a' }, user: 'y' });
        await apps.handle(form);
        assert.strictEqual(apps.pendingFor('gf3', typeId, 'y'), null);
        assert.ok(/could not be delivered/.test(form.calls.replies[0].content));
    });

    // ---- sticky ----
    await test('a sticky message is stored per channel and moves back below new messages', async () => {
        assert.strictEqual(sticky.set('gk', 'ck', 'Read the rules', 'u'), 'saved');
        const sent = []; const deleted = [];
        const channel = {
            id: 'ck',
            messages: { delete: async id => { deleted.push(id); } },
            send: async p => { sent.push(p); return { id: `s${sent.length}` }; }
        };

        await sticky.repost(channel);
        assert.strictEqual(sticky.get('ck').message_id, 's1');

        const fromUser = { guild: { id: 'gk' }, id: 'userMsg', channel };
        await sticky.handleMessage(fromUser, 5);
        await new Promise(r => setTimeout(r, 40));
        assert.strictEqual(sent.length, 2);
        assert.deepStrictEqual(deleted, ['s1']);

        // The sticky itself does not retrigger a repost
        await sticky.handleMessage({ guild: { id: 'gk' }, id: 's2', channel }, 5);
        await new Promise(r => setTimeout(r, 40));
        assert.strictEqual(sent.length, 2);

        assert.strictEqual(sticky.remove('ck'), true);
        assert.strictEqual(sticky.get('ck'), null);
    });

    // ---- settings cache ----
    await test('server settings are cached, follow every change, and cannot be corrupted by callers', () => {
        database.setGuild('gcache', 'log_channel_id', 'one');
        const first = database.guild('gcache');
        first.log_channel_id = 'tampered';
        assert.strictEqual(database.guild('gcache').log_channel_id, 'one');
        database.setGuild('gcache', 'log_channel_id', 'two');
        assert.strictEqual(database.guild('gcache').log_channel_id, 'two');
    });

    // ---- leveling: multipliers, ignored roles, voice ----
    function xpMember(id, roleIds = []) {
        return { id, user: { id, bot: false }, roles: { cache: new Collection(roleIds.map(r => [r, { id: r }])), add: async () => {} } };
    }
    const xpMessage = (guildId, member, channelId = 'chat') => ({
        guild: { id: guildId }, author: { id: member.id, bot: false }, member, content: 'hi', attachments: new Map(),
        channel: { id: channelId, isThread: () => false }
    });

    await test('multipliers combine as server x best role x channel and are capped', () => {
        leveling.setMultiplier('gm', 'global', null, 2);
        leveling.setMultiplier('gm', 'role', 'booster', 1.5);
        leveling.setMultiplier('gm', 'role', 'vip', 3);
        leveling.setMultiplier('gm', 'channel', 'events', 2);

        assert.strictEqual(leveling.multiplierFor('gm', xpMember('a'), 'chat'), 2);
        assert.strictEqual(leveling.multiplierFor('gm', xpMember('a', ['booster', 'vip']), 'chat'), 6, 'highest role only');
        assert.strictEqual(leveling.multiplierFor('gm', xpMember('a', ['vip']), 'events'), 10, 'capped at the maximum');
        assert.throws(() => leveling.setMultiplier('gm', 'global', null, 50));

        assert.strictEqual(leveling.removeMultiplier('gm', 'role', 'vip'), true);
        assert.strictEqual(leveling.multiplierFor('gm', xpMember('a', ['vip']), 'chat'), 2);
        assert.strictEqual(leveling.listMultipliers('gm').length, 3);
    });

    await test('message XP uses the multiplier and skips ignored roles and channels', async () => {
        leveling.setConfig('gx', { xp_min: 10, xp_max: 10, cooldown: 0 });
        leveling.setMultiplier('gx', 'global', null, 2);

        const plain = xpMember('p1');
        assert.strictEqual((await leveling.handleMessage(xpMessage('gx', plain), 1000, () => 0)).xp, 20);

        leveling.toggleIgnoredRole('gx', 'muted');
        assert.strictEqual(await leveling.handleMessage(xpMessage('gx', xpMember('p2', ['muted'])), 1000), null);
        assert.strictEqual(leveling.toggleIgnoredRole('gx', 'muted'), false, 'toggling again resumes it');
        assert.ok(await leveling.handleMessage(xpMessage('gx', xpMember('p3', ['muted'])), 1000, () => 0));

        leveling.toggleIgnored('gx', 'quiet');
        assert.strictEqual(await leveling.handleMessage(xpMessage('gx', xpMember('p4'), 'quiet'), 1000), null);
    });

    await test('voice XP needs company, skips deafened members, bots and the AFK channel, and does not count messages', async () => {
        leveling.setConfig('gv', { voice_xp: 1, voice_xp_rate: 5 });

        const state = (id, channelId, extra = {}) => ({ member: { ...xpMember(id), user: { id, bot: !!extra.bot } }, channelId, selfDeaf: false, serverDeaf: false, ...extra });
        const states = [
            state('v1', 'room'), state('v2', 'room'), state('v3', 'room', { selfDeaf: true }), state('bot1', 'room', { bot: true }),
            state('solo', 'empty'), state('afk1', 'afk'), state('afk2', 'afk')
        ];
        const guild = { id: 'gv', name: 'V', afkChannelId: 'afk', channels: { cache: new Map() }, voiceStates: { cache: new Map(states.map((x, i) => [i, x])) } };

        assert.strictEqual(await leveling.awardVoiceForGuild(guild), 2);
        assert.strictEqual(database.xp('gv', 'v1').xp, 5);
        assert.strictEqual(database.xp('gv', 'v1').messages, 0, 'voice time is not a message');
        assert.strictEqual(database.xp('gv', 'v3').xp, 0);
        assert.strictEqual(database.xp('gv', 'solo').xp, 0);
        assert.strictEqual(database.xp('gv', 'afk1').xp, 0);
        assert.strictEqual(database.db.prepare("SELECT voice_seconds FROM xp_users WHERE guild_id='gv' AND user_id='v1'").get().voice_seconds, 60);

        leveling.setConfig('gv', { voice_xp: 0 });
        assert.strictEqual(await leveling.awardVoiceForGuild(guild), 0, 'can be switched off');
    });

    // ---- durations and temporary bans ----
    await test('durations parse strictly and format back', () => {
        assert.strictEqual(parseDuration('90m'), 90 * 60000);
        assert.strictEqual(parseDuration('1d12h'), 36 * 3600000);
        assert.strictEqual(parseDuration('7 d'), 7 * 86400000);
        for (const bad of ['', 'forever', '0m', '12', '-5h', '400d', null]) assert.strictEqual(parseDuration(bad), null, String(bad));
        assert.strictEqual(formatDuration(36 * 3600000), '1d 12h');
        assert.strictEqual(formatDuration(90 * 60000), '1h 30m');
    });

    await test('temporary bans are lifted when due, survive restarts, and tolerate manual unbans', async () => {
        const unbanned = [];
        const mk = (failWith) => ({
            id: 'tg', name: 'TG',
            members: { unban: async (id) => { if (failWith) { const e = new Error('Unknown Ban'); e.code = failWith; throw e; } unbanned.push(id); } },
            channels: { cache: new Map() }
        });
        const guild = mk();
        const client = { user: { id: 'bot' }, guilds: { cache: new Map([['tg', guild], ['tg2', mk(10026)], ['tg3', mk(50013)]]) } };

        tempBans.add('tg', 'later', Date.now() + 3600e3);
        tempBans.add('tg', 'due', Date.now() - 1000);
        tempBans.add('tg2', 'manual', Date.now() - 1000);
        tempBans.add('tg3', 'noperm', Date.now() - 1000);
        tempBans.add('gone', 'orphan', Date.now() - 1000);

        await tempBans.tick(client);

        assert.deepStrictEqual(unbanned, ['due']);
        assert.ok(tempBans.get('tg', 'later'), 'not due yet');
        assert.strictEqual(tempBans.get('tg', 'due'), null);
        assert.strictEqual(tempBans.get('tg2', 'manual'), null, 'already unbanned by hand: just clean up');
        assert.ok(tempBans.get('tg3', 'noperm'), 'real failures are retried next time');
        assert.strictEqual(tempBans.get('gone', 'orphan'), null, 'bot left that server');
        assert.strictEqual(database.db.prepare("SELECT COUNT(*) n FROM mod_cases WHERE guild_id='tg' AND user_id='due' AND action='UNBAN'").get().n, 1);
    });

    // ---- auto responses ----
    function chatMessage(guildId, content, channelId = 'c1', authorId = 'u1') {
        const sent = [];
        return { guild: { id: guildId, name: 'S' }, author: { id: authorId, bot: false, username: 'Sam' }, content, id: 'm1',
            channel: { id: channelId, send: async p => { sent.push(p); } }, _sent: sent };
    }

    await test('auto responses match by type, fill placeholders and respect the cooldown', async () => {
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: 'server ip', response: 'Hi {user}, play.example.net' }), 'added');
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: 'SERVER IP', response: 'x' }), 'exists');
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: 'cat', response: 'Cats!', matchType: 'word', cooldown: 0 }), 'added');
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: '!rules', response: 'Rules here', matchType: 'startswith', cooldown: 0 }), 'added');
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: 'ping', response: 'pong', matchType: 'exact', cooldown: 0 }), 'added');

        const a = chatMessage('gar', 'what is the Server IP?');
        assert.strictEqual(await responder.handleMessage(a, 1000), true);
        assert.strictEqual(a._sent[0].content, 'Hi <@u1>, play.example.net');

        const again = chatMessage('gar', 'server ip please');
        assert.strictEqual(await responder.handleMessage(again, 2000), false, 'cooldown in the same channel');
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'server ip', 'c2'), 2000), true, 'other channel is separate');
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'server ip'), 1000 + 10001), true, 'after the cooldown');

        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'my cat is cute'), 1), true);
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'concatenate'), 1), false, 'whole word only');
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', '!rules please'), 1), true);
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'ping'), 1), true);
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'ping pong'), 1), false, 'exact only');
    });

    await test('auto responses ignore bots and other servers, and removal takes effect at once', async () => {
        const bot = chatMessage('gar', 'ping'); bot.author.bot = true;
        assert.strictEqual(await responder.handleMessage(bot, 1), false);
        assert.strictEqual(await responder.handleMessage(chatMessage('other-guild', 'ping'), 1), false);
        assert.strictEqual(responder.remove('gar', 'PING'), true);
        assert.strictEqual(await responder.handleMessage(chatMessage('gar', 'ping'), 1), false);
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: '', response: 'x' }), 'bad-trigger');
        assert.strictEqual(responder.add({ guildId: 'gar', trigger: 'a', response: 'x'.repeat(1001) }), 'bad-response');
    });

    // ---- reputation ----
    await test('reputation: one point per cooldown, not to yourself or bots, with a ranked leaderboard', () => {
        const base = { guildId: 'grep', giverId: 'a', receiverId: 'b' };
        assert.deepStrictEqual(reputation.give({ ...base, giverId: 'a', receiverId: 'a' }), { ok: false, reason: 'self' });
        assert.deepStrictEqual(reputation.give({ ...base, receiverIsBot: true }), { ok: false, reason: 'bot' });

        const first = reputation.give({ ...base, reason: 'helped' }, 1000);
        assert.deepStrictEqual(first, { ok: true, points: 1 });
        const second = reputation.give({ ...base, receiverId: 'c' }, 2000);
        assert.strictEqual(second.reason, 'cooldown');
        assert.ok(second.retryMs > 0);

        assert.strictEqual(reputation.give({ ...base, receiverId: 'c' }, 1000 + reputation.COOLDOWN_MS).ok, true);
        reputation.give({ guildId: 'grep', giverId: 'z', receiverId: 'b' }, 5000);

        assert.deepStrictEqual(reputation.leaderboard('grep').map(r => [r.user_id, r.points]), [['b', 2], ['c', 1]]);
        assert.strictEqual(reputation.rankOf('grep', 'b'), 1);
        assert.strictEqual(reputation.rankOf('grep', 'nobody'), null);
        assert.strictEqual(reputation.recent('grep', 'b').length, 2);
    });

    // ---- embed builder ----
    await test('embed forms validate colours, links and sizes', () => {
        assert.ok(embedBuilder.build({ title: '', description: '' }).error);
        assert.ok(embedBuilder.build({ title: 'x', color: 'red' }).error);
        assert.ok(embedBuilder.build({ title: 'x', image: 'http://insecure.example/a.png' }).error);
        assert.ok(embedBuilder.build({ title: 'x', thumbnail: 'javascript:alert(1)' }).error);
        assert.ok(embedBuilder.build({ title: 'x'.repeat(257) }).error);
        const ok = embedBuilder.build({ title: 'Rules', description: 'Be kind', color: '#5865F2', image: 'https://example.com/a.png' });
        assert.strictEqual(ok.embed.data.color, 0x5865F2);
        assert.strictEqual(ok.embed.data.image.url, 'https://example.com/a.png');
        assert.strictEqual(ok.embed.data.footer, undefined, 'no footer');
    });

    await test('embed message references accept links and plain IDs', () => {
        assert.deepStrictEqual(embedBuilder.parseMessageRef('https://discord.com/channels/111111111111111111/222222222222222222/333333333333333333', 'x'),
            { channelId: '222222222222222222', messageId: '333333333333333333' });
        assert.deepStrictEqual(embedBuilder.parseMessageRef('333333333333333333', 'fallback'), { channelId: 'fallback', messageId: '333333333333333333' });
        assert.strictEqual(embedBuilder.parseMessageRef('nope', 'x'), null);
    });

    // ---- routing through the real interaction handler ----
    await test('buttons and forms reach their feature through the real interactionCreate handler', async () => {
        const handler = require('../events/interactionCreate');
        const calls = [];
        const mkInteraction = (customId, kind) => new Proxy({
            customId, guildId: 'route-g', guild: { id: 'route-g' }, user: { id: 'u' }, client: { commands: new Map() },
            isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal',
            reply: async p => { calls.push(p.content); }, update: async () => { calls.push('updated'); }, followUp: async () => {},
            replied: false, deferred: false
        }, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' && k.startsWith('is') ? () => false : undefined)) });

        // An event that does not exist answers itself, proving the event handler ran.
        await handler.execute(mkInteraction('oscar_event:99999:going', 'button'));
        assert.ok(calls.includes('This event no longer exists.'), JSON.stringify(calls));

        await handler.execute(mkInteraction('oscar_sugg:99999:up', 'button'));
        assert.ok(calls.includes('This suggestion no longer exists.'), JSON.stringify(calls));

        await handler.execute(mkInteraction('oscar_app:approve:99999', 'button'));
        assert.ok(calls.includes('This application no longer exists.'), JSON.stringify(calls));
    });

    // ---- ticket inactivity and feedback ----
    const HOUR = 3600e3;
    const snow = ts => SnowflakeUtil.generate({ timestamp: ts }).toString();

    function seedTickets(tickets) {
        fs.writeFileSync(path.join(dir, 'tickets.json'), JSON.stringify({ nextNumber: 10, tickets }));
    }

    await test('inactive tickets are warned once, cleared by a reply, and closed after the grace period', async () => {
        const now = Date.now();
        const closed = [];
        const original = ticketSystem.closeTicketFlow;
        ticketSystem.closeTicketFlow = async (channel, ticket, actor, note) => { closed.push({ id: ticket.ticketId, actor: actor.id, note }); ticketSystem.updateTicket(ticket.ticketId, { status: 'closed' }); };

        try {
            const sent = [];
            const mkChannel = (id, lastTs) => ({ id, lastMessageId: snow(lastTs), send: async p => { sent.push({ id, ...p }); } });
            const channels = {
                stale: mkChannel('ch-stale', now - 100 * HOUR),
                fresh: mkChannel('ch-fresh', now - 2 * HOUR),
                replied: mkChannel('ch-replied', now - 1 * HOUR),
                overdue: mkChannel('ch-overdue', now - 26 * HOUR)
            };
            const client = { user: { id: 'bot' }, channels: { cache: new Map(Object.values(channels).map(c => [c.id, c])) } };

            const base = { guildId: 'gt', status: 'open', userId: 'owner' };
            seedTickets({
                stale: { ...base, ticketId: 'stale', channelId: 'ch-stale', createdAt: new Date(now - 200 * HOUR).toISOString() },
                fresh: { ...base, ticketId: 'fresh', channelId: 'ch-fresh', createdAt: new Date(now - 3 * HOUR).toISOString() },
                replied: { ...base, ticketId: 'replied', channelId: 'ch-replied', createdAt: new Date(now - 90 * HOUR).toISOString(), inactivityWarnedAt: now - 5 * HOUR },
                overdue: { ...base, ticketId: 'overdue', channelId: 'ch-overdue', createdAt: new Date(now - 90 * HOUR).toISOString(), inactivityWarnedAt: now - 25 * HOUR },
                done: { ...base, ticketId: 'done', channelId: 'ch-none', status: 'closed', createdAt: new Date(now - 500 * HOUR).toISOString() }
            });

            const result = await ticketInactivity.sweep(client, now);
            assert.deepStrictEqual(result, { warned: 1, closed: 1 });
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0].id, 'ch-stale');
            assert.ok(sent[0].content.includes('<@owner>'));
            assert.deepStrictEqual(closed, [{ id: 'overdue', actor: 'bot', note: 'Closed automatically after no activity.' }]);

            const stored = JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8')).tickets;
            assert.ok(stored.stale.inactivityWarnedAt, 'warning recorded');
            assert.strictEqual(stored.replied.inactivityWarnedAt, null, 'a reply after the warning cancels it');

            const again = await ticketInactivity.sweep(client, now + 60000);
            assert.deepStrictEqual(again, { warned: 0, closed: 0 }, 'no repeat warning');
        } finally {
            ticketSystem.closeTicketFlow = original;
        }
    });

    await test('inactivity handling can be switched off per server', async () => {
        const now = Date.now();
        database.setGuild('goff', 'ticket_inactivity_hours', 0);
        assert.strictEqual(ticketInactivity.hoursFor('goff'), 0);
        assert.strictEqual(ticketInactivity.hoursFor('never-set'), ticketInactivity.DEFAULT_HOURS);

        seedTickets({ t: { ticketId: 't', guildId: 'goff', status: 'open', userId: 'o', channelId: 'c-off', createdAt: new Date(now - 900 * HOUR).toISOString() } });
        const sent = [];
        const client = { user: { id: 'bot' }, channels: { cache: new Map([['c-off', { id: 'c-off', lastMessageId: snow(now - 900 * HOUR), send: async p => sent.push(p) }]]) } };
        assert.deepStrictEqual(await ticketInactivity.sweep(client, now), { warned: 0, closed: 0 });
        assert.strictEqual(sent.length, 0);
    });

    await test('only the ticket owner can rate a ticket, once, and the rating is saved and logged', async () => {
        seedTickets({ fb1: { ticketId: 'fb1', guildId: 'gfb', status: 'closed', userId: 'owner', channelId: 'x', createdAt: new Date().toISOString() } });

        const logged = [];
        const originalLog = ticketSystem.logAction;
        ticketSystem.logAction = async (guild, ticket, action, actor, details) => { logged.push({ action, details }); };

        try {
            const press = (userId, rating) => {
                const calls = { replies: [], updates: [] };
                return {
                    customId: `oscar_fb:fb1:${rating}`, user: { id: userId }, calls,
                    client: { guilds: { cache: new Map([['gfb', { id: 'gfb' }]]) } },
                    reply: async p => calls.replies.push(p.content), update: async p => calls.updates.push(p)
                };
            };

            const stranger = press('someone-else', 5);
            await ticketFeedback.handleButton(stranger);
            assert.ok(/Only the person/.test(stranger.calls.replies[0]));

            const owner = press('owner', 4);
            await ticketFeedback.handleButton(owner);
            assert.strictEqual(owner.calls.updates.length, 1);
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8')).tickets.fb1.feedback.rating, 4);
            assert.deepStrictEqual(logged, [{ action: 'feedback', details: 'Rating: 4/5 (Very good)' }]);

            const second = press('owner', 1);
            await ticketFeedback.handleButton(second);
            assert.ok(/already rated/.test(second.calls.replies[0]));
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8')).tickets.fb1.feedback.rating, 4);

            const missing = press('owner', 3); missing.customId = 'oscar_fb:nope:3';
            await ticketFeedback.handleButton(missing);
            assert.ok(/no longer available/.test(missing.calls.replies[0]));
        } finally {
            ticketSystem.logAction = originalLog;
        }
    });

    await test('rating buttons work in direct messages through the real interaction handler', async () => {
        seedTickets({ fb2: { ticketId: 'fb2', guildId: 'gfb', status: 'closed', userId: 'owner2', channelId: 'x', createdAt: new Date().toISOString() } });
        const original = ticketSystem.logAction;
        ticketSystem.logAction = async () => {};
        try {
            const handler = require('../events/interactionCreate');
            const updates = [];
            const interaction = new Proxy({
                customId: 'oscar_fb:fb2:5', guild: null, guildId: null, user: { id: 'owner2' },
                client: { commands: new Map(), guilds: { cache: new Map() } },
                isButton: () => true, update: async p => updates.push(p), reply: async () => {}, replied: false, deferred: false
            }, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' && k.startsWith('is') ? () => false : undefined)) });
            await handler.execute(interaction);
            assert.strictEqual(updates.length, 1);
        } finally {
            ticketSystem.logAction = original;
        }
    });

    // ---- temporary channels ----
    function tempGuild(id, { community = true, botPerms = true, categoryChildren = 0 } = {}) {
        const created = [];
        const guild = {
            id, name: `Guild ${id}`, features: community ? ['COMMUNITY'] : [],
            roles: { everyone: { id: `${id}-everyone` }, cache: new Collection([['mods', { id: 'mods' }]]) },
            members: { me: { id: 'bot', permissions: { has: () => botPerms } }, cache: new Collection(), fetch: async uid => guild._members.get(uid) ?? null },
            channels: {
                cache: new Collection(),
                create: async opts => {
                    const ch = {
                        id: `chan${created.length + 1}-${id}`, name: opts.name, type: opts.type, topic: opts.topic ?? null, guild, parentId: opts.parent,
                        client: { user: { id: 'bot' } },
                        permissionOverwrites: { cache: new Collection((opts.permissionOverwrites ?? []).map(o => [o.id, { id: o.id, type: o.id === `${id}-everyone` ? 0 : 1, allow: { has: () => false }, deny: { has: f => (o.deny ?? []).includes(f) } }])), edit: async () => {}, delete: async () => {} },
                        delete: async () => { guild.channels.cache.delete(ch.id); }, send: async p => { ch._sent.push(p); return { id: 'm' }; }, setName: async n => { ch.name = n; }, setTopic: async () => {}, _sent: [], _posts: [], _opts: opts,
                        threads: { create: async o => { ch._posts.push(o); return { pin: async () => { ch._pinned = true; } }; } }
                    };
                    created.push(ch);
                    guild.channels.cache.set(ch.id, ch);
                    return ch;
                }
            },
            _members: new Map(), _created: created
        };
        if (categoryChildren) guild.channels.cache.set('cat1', { id: 'cat1', children: { cache: { size: categoryChildren } } });
        return guild;
    }
    const tm = (id, name = id) => ({ id, user: { id, tag: name, bot: false }, toString: () => `<@${id}>` });

    await test('temporary channel settings are validated and clamped', () => {
        const base = temp.getConfig('gt1');
        assert.deepStrictEqual([base.max_per_member, base.inactivity_hours, base.lifetime_hours, base.private_default], [1, 24, 0, 1]);
        const set = temp.setConfig('gt1', { max_per_member: 99, inactivity_hours: -5, lifetime_hours: 48, types: 'forum,nonsense,text,forum', private_default: 0, bogus: 'x' });
        assert.deepStrictEqual([set.max_per_member, set.inactivity_hours, set.lifetime_hours, set.private_default], [5, 0, 48, 0]);
        assert.strictEqual(set.types, 'forum,text');
        assert.strictEqual(set.bogus, undefined);
    });

    await test('forums and announcement channels are only offered on Community servers', () => {
        assert.deepStrictEqual(temp.availableTypes(tempGuild('gt2', { community: true })), ['text', 'forum', 'announcement']);
        assert.deepStrictEqual(temp.availableTypes(tempGuild('gt3', { community: false })), ['text']);
        temp.setConfig('gt4', { types: 'forum' });
        assert.deepStrictEqual(temp.availableTypes(tempGuild('gt4', { community: false }), temp.getConfig('gt4')), []);
    });

    await test('channel names are cleaned up', () => {
        assert.strictEqual(temp.sanitizeName('  My Cool  Room!! '), 'my-cool-room');
        assert.strictEqual(temp.sanitizeName('---a--b---'), 'a-b');
        assert.strictEqual(temp.sanitizeName('!!!'), null);
        assert.strictEqual(temp.sanitizeName('x'.repeat(200)).length, temp.MAX_NAME);
        assert.strictEqual(temp.sanitizeName('café_77'), 'café_77');
    });

    await test('creating a channel stores it, makes it private by default and gives the owner the rights', async () => {
        const guild = tempGuild('gt5');
        const owner = tm('own1');
        const r = await temp.createChannel({ guild, member: owner, type: 'forum', name: 'Build Help', topic: 'Questions about builds' }, 1000);
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channel.name, 'build-help');
        assert.strictEqual(r.channel._opts.type, 15, 'a forum channel');
        assert.strictEqual(temp.get(r.channel.id).owner_id, 'own1');

        const everyone = r.channel._opts.permissionOverwrites.find(o => o.id === 'gt5-everyone');
        assert.ok(everyone.deny.includes(PermissionFlagsBits.ViewChannel), 'private to everyone else');
        const ownerOverwrite = r.channel._opts.permissionOverwrites.find(o => o.id === 'own1');
        assert.ok(ownerOverwrite.allow.includes(PermissionFlagsBits.ManageMessages));
        assert.ok(r.channel._opts.permissionOverwrites.find(o => o.id === 'bot').allow.includes(PermissionFlagsBits.ManageChannels));
    });

    await test('public channels are read-only for everyone else, and forums also block new posts', async () => {
        const guild = tempGuild('gt6');
        const r = await temp.createChannel({ guild, member: tm('o'), type: 'forum', name: 'open', visibility: 'public' });
        const everyone = r.channel._opts.permissionOverwrites.find(o => o.id === 'gt6-everyone');
        assert.ok(everyone.allow.includes(PermissionFlagsBits.ViewChannel));
        assert.ok(everyone.deny.includes(PermissionFlagsBits.SendMessages));
        assert.ok(everyone.deny.includes(PermissionFlagsBits.CreatePublicThreads));
    });

    await test('the per-member limit counts only channels that still exist', async () => {
        const guild = tempGuild('gt7');
        const owner = tm('lim');
        const first = await temp.createChannel({ guild, member: owner, type: 'text', name: 'one' });
        assert.strictEqual(first.ok, true);
        const second = await temp.createChannel({ guild, member: owner, type: 'text', name: 'two' });
        assert.deepStrictEqual([second.ok, second.reason, second.limit], [false, 'limit', 1]);

        guild.channels.cache.delete(first.channel.id); // someone deleted it by hand
        assert.strictEqual((await temp.createChannel({ guild, member: owner, type: 'text', name: 'two' })).ok, true);
        assert.strictEqual(temp.get(first.channel.id), null, 'stale record forgotten');
    });

    await test('creation is refused for unavailable types, bad names, filtered words, missing permissions and full categories', async () => {
        const g = tempGuild('gt8', { community: false });
        assert.strictEqual((await temp.createChannel({ guild: g, member: tm('a'), type: 'forum', name: 'x' })).reason, 'type-unavailable');
        assert.strictEqual((await temp.createChannel({ guild: g, member: tm('a'), type: 'text', name: '!!!' })).reason, 'bad-name');

        badWordsService.add('gt8', 'darn');
        assert.strictEqual((await temp.createChannel({ guild: g, member: tm('a'), type: 'text', name: 'Darn Room' })).reason, 'filtered-name');
        assert.strictEqual((await temp.createChannel({ guild: g, member: tm('a'), type: 'text', name: 'fine', topic: 'what the darn' })).reason, 'filtered-name');

        const noPerms = tempGuild('gt9', { botPerms: false });
        assert.strictEqual((await temp.createChannel({ guild: noPerms, member: tm('a'), type: 'text', name: 'x' })).reason, 'bot-permissions');

        temp.setConfig('gt10', { category_id: 'cat1' });
        const full = tempGuild('gt10', { categoryChildren: 50 });
        assert.strictEqual((await temp.createChannel({ guild: full, member: tm('a'), type: 'text', name: 'x' })).reason, 'category-full');
        temp.setConfig('gt11', { category_id: 'gone' });
        assert.strictEqual((await temp.createChannel({ guild: tempGuild('gt11'), member: tm('a'), type: 'text', name: 'x' })).reason, 'category-missing');
    });

    await test('a failed Discord call reports an error and leaves no record', async () => {
        const guild = tempGuild('gt12');
        guild.channels.create = async () => { throw new Error('Missing Access'); };
        const r = await temp.createChannel({ guild, member: tm('a'), type: 'text', name: 'x' });
        assert.deepStrictEqual([r.ok, r.reason], [false, 'failed']);
        assert.strictEqual(temp.listForGuild('gt12').length, 0);
    });

    // Earlier tests leave rows for other servers; the sweep rightly forgets those, so start each sweep test clean.
    const resetTemp = () => database.db.exec('DELETE FROM temp_channels');
    function sweepClient(guild) { return { guilds: { cache: new Map([[guild.id, guild]]) } }; }
    const H = 3600e3;

    await test('clean-up: warns a quiet text channel, cancels on activity, then deletes it', async () => {
        resetTemp();
        const guild = tempGuild('gs1');
        temp.setConfig('gs1', { inactivity_hours: 24 });
        const owner = tm('so1'); guild._members.set('so1', owner);
        const now = Date.now();
        const r = await temp.createChannel({ guild, member: owner, type: 'text', name: 'quiet' }, now - 30 * H);
        const channel = r.channel;
        channel.lastMessageId = SnowflakeUtil.generate({ timestamp: now - 30 * H }).toString();

        assert.deepStrictEqual(await temp.sweep(sweepClient(guild), now), { removed: 0, warned: 1, forgotten: 0 });
        assert.ok(channel._sent[0].content.includes('<@so1>'));
        assert.deepStrictEqual(await temp.sweep(sweepClient(guild), now + 60000), { removed: 0, warned: 0, forgotten: 0 }, 'no second warning');

        // Someone writes: the warning is cancelled.
        channel.lastMessageId = SnowflakeUtil.generate({ timestamp: now + 120000 }).toString();
        await temp.sweep(sweepClient(guild), now + 130000);
        assert.strictEqual(temp.get(channel.id).warned_at, null);

        // Quiet again, warned again, then removed after the grace period.
        channel.lastMessageId = SnowflakeUtil.generate({ timestamp: now - 30 * H }).toString();
        await temp.sweep(sweepClient(guild), now + 200000);
        assert.ok(temp.get(channel.id).warned_at);
        const later = await temp.sweep(sweepClient(guild), now + 200000 + temp.WARN_BEFORE_MS + 1000);
        assert.strictEqual(later.removed, 1);
        assert.strictEqual(temp.get(channel.id), null);
        assert.ok(!guild.channels.cache.has(channel.id));
    });

    await test('clean-up: forums are removed without a warning, and forum replies count as activity', async () => {
        resetTemp();
        const guild = tempGuild('gs2');
        temp.setConfig('gs2', { inactivity_hours: 24 });
        const owner = tm('so2'); guild._members.set('so2', owner);
        const now = Date.now();
        const r = await temp.createChannel({ guild, member: owner, type: 'forum', name: 'board' }, now - 40 * H);
        r.channel.lastMessageId = SnowflakeUtil.generate({ timestamp: now - 40 * H }).toString();
        r.channel.threads = { cache: new Collection([['t1', { lastMessageId: SnowflakeUtil.generate({ timestamp: now - 2 * H }).toString() }]]) };

        assert.deepStrictEqual(await temp.sweep(sweepClient(guild), now), { removed: 0, warned: 0, forgotten: 0 }, 'a recent reply keeps it alive');
        r.channel.threads = { cache: new Collection() };
        assert.strictEqual((await temp.sweep(sweepClient(guild), now)).removed, 1);
    });

    await test('clean-up: lifetime, owner leaving, deleted channels and removed servers', async () => {
        resetTemp();
        const guild = tempGuild('gs3');
        temp.setConfig('gs3', { inactivity_hours: 0, lifetime_hours: 2 });
        const now = Date.now();
        guild._members.set('a', tm('a')); guild._members.set('b', tm('b'));
        temp.setConfig('gs3b', {});

        const expiring = (await temp.createChannel({ guild, member: tm('a'), type: 'text', name: 'short' }, now - 3 * H)).channel;
        const orphan = (await temp.createChannel({ guild, member: tm('b'), type: 'text', name: 'orphan' }, now)).channel;
        const ghost = (await temp.createChannel({ guild, member: tm('c'), type: 'text', name: 'ghost' }, now)).channel; // owner 'c' is not in the server
        require('../services/database').db.prepare('UPDATE temp_channels SET expires_at=NULL WHERE channel_id=?').run(orphan.id);
        guild.channels.cache.delete(orphan.id);
        db_row('gone-guild');

        function db_row(guildId) {
            require('../services/database').db.prepare("INSERT INTO temp_channels(channel_id, guild_id, owner_id, type, name, created_at) VALUES('x-chan', ?, 'z', 'text', 'n', 1)").run(guildId);
        }

        const result = await temp.sweep(sweepClient(guild), now);
        assert.deepStrictEqual(result, { removed: 2, warned: 0, forgotten: 2 });
        assert.strictEqual(temp.get(expiring.id), null);
        assert.strictEqual(temp.get(ghost.id), null);
        assert.strictEqual(temp.get('x-chan'), null);
    });

    await test('inviting, removing and transferring', async () => {
        const guild = tempGuild('gm1');
        const owner = tm('mo');
        const r = await temp.createChannel({ guild, member: owner, type: 'text', name: 'club' });
        const edits = [];
        r.channel.permissionOverwrites.edit = async (id, patch) => { edits.push([id, patch]); r.channel.permissionOverwrites.cache.set(id, { id, type: 1, deny: { has: () => false } }); };
        r.channel.permissionOverwrites.delete = async id => { r.channel.permissionOverwrites.cache.delete(id); };

        assert.strictEqual(await temp.invite(r.channel, r.record, 'mo'), 'owner');
        assert.strictEqual(await temp.invite(r.channel, r.record, 'f1'), 'added');
        assert.strictEqual(await temp.invite(r.channel, r.record, 'f1'), 'exists');
        assert.strictEqual(edits[0][1].ViewChannel, true);
        assert.strictEqual(edits[0][1].ManageMessages, undefined, 'invited members get no manage rights');
        assert.deepStrictEqual(temp.invitedIds(r.channel, r.record), ['f1']);

        assert.strictEqual(await temp.uninvite(r.channel, r.record, 'nobody'), 'missing');
        assert.strictEqual(await temp.uninvite(r.channel, r.record, 'f1'), 'removed');
        assert.strictEqual(await temp.uninvite(r.channel, r.record, 'mo'), 'owner');

        for (let i = 0; i < temp.MAX_INVITED; i++) await temp.invite(r.channel, r.record, `m${i}`);
        assert.strictEqual(await temp.invite(r.channel, r.record, 'one-too-many'), 'full');

        assert.strictEqual(await temp.transfer(r.channel, r.record, 'mo'), false);
        assert.strictEqual(await temp.transfer(r.channel, r.record, 'newboss'), true);
        assert.strictEqual(temp.get(r.channel.id).owner_id, 'newboss');
        const toNew = edits.find(e => e[0] === 'newboss')[1];
        const toOld = edits.filter(e => e[0] === 'mo').pop()[1];
        assert.strictEqual(toNew.ManageMessages, true);
        assert.strictEqual(toOld.ManageMessages, null, 'the previous owner loses manage rights');
    });

    // ---- temporary channels: panel and interactions ----
    await test('the panel only offers types the server can use, and setup screen shows the settings', () => {
        const community = tempGuild('gp1', { community: true });
        const opts = tempUI.buildPanel(community).components[0].toJSON().components[0].options.map(o => o.value);
        assert.deepStrictEqual(opts, ['text', 'forum', 'announcement']);

        const plain = tempGuild('gp2', { community: false });
        assert.deepStrictEqual(tempUI.buildPanel(plain).components[0].toJSON().components[0].options.map(o => o.value), ['text']);

        temp.setConfig('gp3', { types: 'forum' });
        assert.strictEqual(tempUI.buildPanel(tempGuild('gp3', { community: false })).components.length, 0, 'nothing to pick');

        const screen = tempUI.buildSetupScreen(community);
        assert.strictEqual(screen.components.length, 5);
        assert.strictEqual(screen.embeds[0].data.footer, undefined, 'no footer');
        assert.ok(screen.embeds[0].data.fields.some(f => f.name === 'Per member'));
    });

    await test('limits form accepts only whole numbers in range', () => {
        assert.deepStrictEqual(tempUI.parseLimits({ max: '3', idle: '48', life: '0' }).values, { max_per_member: 3, inactivity_hours: 48, lifetime_hours: 0 });
        assert.ok(tempUI.parseLimits({ max: 'x', idle: '1', life: '1' }).error);
        assert.ok(tempUI.parseLimits({ max: '6', idle: '1', life: '1' }).error);
        assert.ok(tempUI.parseLimits({ max: '1', idle: '-1', life: '1' }).error);
        assert.ok(tempUI.parseLimits({ max: '1', idle: '1', life: '721' }).error);
    });

    function tcInteraction(guild, customId, { kind = 'button', values, fields = {}, staff = false, userId = 'u1' } = {}) {
        const calls = { replies: [], updates: [], modals: [], edits: [], deferred: false };
        const member = { id: userId, user: { id: userId, tag: userId }, permissions: { has: () => staff }, roles: { cache: new Collection() } };
        return {
            customId, guild, guildId: guild.id, user: member.user, member, values, calls,
            isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal', isStringSelectMenu: () => kind === 'string', isUserSelectMenu: () => kind === 'user', isAnySelectMenu: () => kind !== 'button' && kind !== 'modal',
            isMessageComponent: () => kind !== 'modal', isFromMessage: () => true,
            fields: { getTextInputValue: id => fields[id] ?? '' },
            reply: async p => { calls.replies.push(p.content ?? p); }, update: async p => { calls.updates.push(p); },
            showModal: async m => { calls.modals.push(m.data.custom_id); }, deferReply: async () => { calls.deferred = true; }, deferUpdate: async () => { calls.deferred = true; },
            editReply: async p => { calls.edits.push(p.content); }
        };
    }

    await test('picking a type opens the form, respecting the limit and availability', async () => {
        const guild = tempGuild('gi1');
        const pick = tcInteraction(guild, 'oscar_tc:create', { kind: 'string', values: ['forum'] });
        await tempUI.handle(pick);
        assert.deepStrictEqual(pick.calls.modals, ['oscar_tc:new:forum']);

        const plain = tempGuild('gi2', { community: false });
        const bad = tcInteraction(plain, 'oscar_tc:create', { kind: 'string', values: ['forum'] });
        await tempUI.handle(bad);
        assert.strictEqual(bad.calls.modals.length, 0);
        assert.ok(/not available/.test(bad.calls.replies[0]));
    });

    await test('submitting the form creates the channel and posts a control panel for text channels', async () => {
        const guild = tempGuild('gi3');
        const form = tcInteraction(guild, 'oscar_tc:new:text', { kind: 'modal', fields: { name: 'Game Night', topic: 'Weekly games' }, userId: 'maker' });
        await tempUI.handle(form);
        assert.ok(form.calls.deferred);
        assert.ok(/Your channel is ready/.test(form.calls.edits[0]), JSON.stringify(form.calls.edits));
        const channel = guild._created[0];
        assert.strictEqual(channel.name, 'game-night');
        assert.strictEqual(channel._sent.length, 1, 'control panel posted');
        const rows = channel._sent[0].components.map(r => r.toJSON().components);
        assert.strictEqual(rows[0].length, 1, 'first row is the member picker');
        assert.ok(rows[0][0].custom_id.endsWith(':add') && rows[0][0].max_values === 25, 'several members can be added at once');
        assert.deepStrictEqual(rows[1].map(c => c.label), ['Members', 'Rename', 'Topic', 'Visibility', 'Delete']);

        const again = tcInteraction(guild, 'oscar_tc:new:text', { kind: 'modal', fields: { name: 'Second' }, userId: 'maker' });
        await tempUI.handle(again);
        assert.ok(/at a time/.test(again.calls.edits[0]));
    });

    await test('forums get the control panel as a pinned post', async () => {
        const guild = tempGuild('gi4');
        await tempUI.handle(tcInteraction(guild, 'oscar_tc:new:forum', { kind: 'modal', fields: { name: 'Forum Room' }, userId: 'maker2' }));
        const forum = guild._created[0];
        assert.strictEqual(forum._sent.length, 0, 'nothing is sent straight into a forum');
        assert.strictEqual(forum._posts.length, 1);
        assert.strictEqual(forum._posts[0].name, 'Channel controls');
        assert.ok(forum._pinned);
    });

    await test('the owner can add several members at once from the panel', async () => {
        const guild = tempGuild('gi4b');
        for (const id of ['a1', 'a2', 'a3']) guild._members.set(id, tm(id));
        guild._members.set('robot', { id: 'robot', user: { id: 'robot', bot: true } });
        const made = await temp.createChannel({ guild, member: tm('own'), type: 'text', name: 'party' });

        const stranger = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:add`, { kind: 'user', values: ['a1'], userId: 'rando' });
        await tempUI.handle(stranger);
        assert.ok(/Only the owner/.test(stranger.calls.replies[0]));

        const pick = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:add`, { kind: 'user', values: ['a1', 'a2', 'a3', 'robot', 'ghost'], userId: 'own' });
        await tempUI.handle(pick);
        assert.ok(/Added 3 members/.test(pick.calls.edits[0]), pick.calls.edits[0]);
        assert.ok(/1 bot skipped/.test(pick.calls.edits[0]) && /1 not in this server/.test(pick.calls.edits[0]));
        assert.strictEqual(made.channel._sent.length, 1, 'the new members are told once');
    });

    await test('the members screen lists people and offers removal and handover', async () => {
        const guild = tempGuild('gi4c');
        const made = await temp.createChannel({ guild, member: tm('own2'), type: 'text', name: 'crew' });
        const screen = tempUI.membersScreen(made.channel, made.record);
        const kinds = screen.components.map(r => r.toJSON().components[0].custom_id);
        assert.ok(kinds.some(id => id.startsWith('oscar_tc:mxf:')), 'handover picker present');
        const topic = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:topic`, { userId: 'own2' });
        await tempUI.handle(topic);
        assert.deepStrictEqual(topic.calls.modals, [`oscar_tc:topic:${made.channel.id}`]);
    });

    await test('first-time setup starts on a one-click screen and quick setup builds everything', async () => {
        const guild = tempGuild('gq1');
        const first = tcInteraction(guild, 'oscar_tc:setup', { staff: true });
        await tempUI.handle(first);
        const ids = first.calls.updates[0].components[0].toJSON().components.map(c => c.custom_id);
        assert.deepStrictEqual(ids, ['oscar_tc:quick', 'oscar_tc:custom']);

        const quick = tcInteraction(guild, 'oscar_tc:quick', { staff: true });
        await tempUI.handle(quick);
        assert.strictEqual(guild._created.length, 2, 'category and panel channel');
        const panelChannel = guild._created[1];
        assert.strictEqual(panelChannel.name, 'create-a-channel');
        assert.strictEqual(panelChannel._sent.length, 1, 'panel posted');
        assert.strictEqual(temp.getConfig('gq1').category_id, guild._created[0].id);
        assert.ok(/Done/.test(quick.calls.edits[0]));

        // From now on /tempchannel setup opens the full settings.
        const again = tcInteraction(guild, 'oscar_tc:setup', { staff: true });
        await tempUI.handle(again);
        assert.ok(again.calls.updates[0].components.length >= 4);
    });

    await test('only the owner or channel managers can use the channel controls', async () => {
        const guild = tempGuild('gi5');
        const made = await temp.createChannel({ guild, member: tm('boss'), type: 'text', name: 'mine' });

        const stranger = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:rename`, { userId: 'rando' });
        await tempUI.handle(stranger);
        assert.ok(/Only the owner/.test(stranger.calls.replies[0]));
        assert.strictEqual(stranger.calls.modals.length, 0);

        const owner = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:rename`, { userId: 'boss' });
        await tempUI.handle(owner);
        assert.deepStrictEqual(owner.calls.modals, [`oscar_tc:rename:${made.channel.id}`]);

        const staff = tcInteraction(guild, `oscar_tc:ctl:${made.channel.id}:delete`, { userId: 'mod', staff: true });
        await tempUI.handle(staff);
        assert.ok(/Delete/.test(staff.calls.replies[0]));

        // Deleting needs a confirmation press from someone allowed to.
        const denied = tcInteraction(guild, `oscar_tc:confirm:${made.channel.id}`, { userId: 'rando' });
        await tempUI.handle(denied);
        assert.ok(temp.get(made.channel.id), 'still there');
        const confirmed = tcInteraction(guild, `oscar_tc:confirm:${made.channel.id}`, { userId: 'boss' });
        await tempUI.handle(confirmed);
        assert.strictEqual(temp.get(made.channel.id), null);
        assert.ok(!guild.channels.cache.has(made.channel.id));
    });

    await test('renaming through the form is filtered and cleaned', async () => {
        const guild = tempGuild('gi6');
        badWordsService.add('gi6', 'darn');
        const made = await temp.createChannel({ guild, member: tm('o6'), type: 'text', name: 'start' });

        const bad = tcInteraction(guild, `oscar_tc:rename:${made.channel.id}`, { kind: 'modal', fields: { name: 'darn it' }, userId: 'o6' });
        await tempUI.handle(bad);
        assert.ok(/not allowed/.test(bad.calls.replies[0]));
        assert.strictEqual(made.channel.name, 'start');

        const ok = tcInteraction(guild, `oscar_tc:rename:${made.channel.id}`, { kind: 'modal', fields: { name: 'New Name' }, userId: 'o6' });
        await tempUI.handle(ok);
        assert.strictEqual(made.channel.name, 'new-name');
        assert.strictEqual(temp.get(made.channel.id).name, 'new-name');
    });

    await test('only staff can change the setup, and changes are saved', async () => {
        const guild = tempGuild('gi7');

        const member = tcInteraction(guild, 'oscar_tc:types', { kind: 'string', values: ['text'], staff: false });
        await tempUI.handle(member);
        assert.ok(/Manage Server/.test(member.calls.replies[0]));
        assert.strictEqual(temp.getConfig('gi7').types, 'text,forum,announcement');

        const staff = tcInteraction(guild, 'oscar_tc:types', { kind: 'string', values: ['text', 'forum'], staff: true });
        await tempUI.handle(staff);
        assert.strictEqual(temp.getConfig('gi7').types, 'text,forum');
        assert.strictEqual(staff.calls.updates.length, 1, 'screen redrawn');

        const cat = tcInteraction(guild, 'oscar_tc:cat', { kind: 'channel', values: ['cat9'], staff: true });
        await tempUI.handle(cat);
        assert.strictEqual(temp.getConfig('gi7').category_id, 'cat9');
        const cleared = tcInteraction(guild, 'oscar_tc:cat', { kind: 'channel', values: [], staff: true });
        await tempUI.handle(cleared);
        assert.strictEqual(temp.getConfig('gi7').category_id, null);

        const toggle = tcInteraction(guild, 'oscar_tc:vis', { staff: true });
        await tempUI.handle(toggle);
        assert.strictEqual(temp.getConfig('gi7').private_default, 0);

        const form = tcInteraction(guild, 'oscar_tc:limitsform', { kind: 'modal', fields: { max: '2', idle: '12', life: '72' }, staff: true });
        await tempUI.handle(form);
        const c = temp.getConfig('gi7');
        assert.deepStrictEqual([c.max_per_member, c.inactivity_hours, c.lifetime_hours], [2, 12, 72]);

        const badForm = tcInteraction(guild, 'oscar_tc:limitsform', { kind: 'modal', fields: { max: '9', idle: '12', life: '72' }, staff: true });
        await tempUI.handle(badForm);
        assert.strictEqual(temp.getConfig('gi7').max_per_member, 2, 'invalid values are not saved');
    });

    await test('/hello offers both setups, and the new button reaches the setup screen through the real handler', async () => {
        const hello = require('../services/voiceSetupUI').getStartedPayload();
        const ids = hello.components[0].toJSON().components.map(c => c.custom_id);
        assert.deepStrictEqual(ids, ['oscar_voice_btn:dv_setup', 'oscar_tc:setup']);

        const handler = require('../events/interactionCreate');
        const guild = tempGuild('gi8');
        const inter = tcInteraction(guild, 'oscar_tc:setup', { staff: true });
        const proxy = new Proxy({ ...inter, client: { commands: new Map() }, replied: false, deferred: false }, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' && k.startsWith('is') ? () => false : undefined)) });
        await handler.execute(proxy);
        assert.strictEqual(inter.calls.updates.length, 1);
        assert.strictEqual(inter.calls.updates[0].embeds[0].data.title, 'Set up temporary channels');
    });

    // ---- /tempchannel command ----
    const tcCommand = require('../commands/tempchannel');

    function cmdInteraction(guild, channel, sub, { options = {}, staff = false, userId = 'u1', member = null, user = null } = {}) {
        const out = { replies: [], defer: false };
        const memberObj = { id: userId, user: { id: userId, tag: userId }, permissions: { has: () => staff }, roles: { cache: new Collection() } };
        return {
            guild, guildId: guild.id, channel, member: memberObj, user: memberObj.user, out,
            options: {
                getSubcommand: () => sub,
                getString: k => options[k] ?? null,
                getMember: () => member, getUser: () => user
            },
            reply: async p => { out.replies.push(p.content ?? (p.embeds ? 'embed' : p)); },
            showModal: async () => {}, update: async () => {}
        };
    }

    await test('/tempchannel only works inside a temporary channel, for its owner', async () => {
        const guild = tempGuild('gc1');
        const made = await temp.createChannel({ guild, member: tm('cown'), type: 'text', name: 'cmdroom' });

        const outside = cmdInteraction(guild, { id: 'plain', isThread: () => false }, 'info', { userId: 'cown' });
        await tcCommand.execute(outside);
        assert.ok(/inside a temporary channel/.test(outside.out.replies[0]));

        const stranger = cmdInteraction(guild, made.channel, 'info', { userId: 'rando' });
        await tcCommand.execute(stranger);
        assert.ok(/Only the owner/.test(stranger.out.replies[0]));

        const owner = cmdInteraction(guild, made.channel, 'info', { userId: 'cown' });
        await tcCommand.execute(owner);
        assert.strictEqual(owner.out.replies[0], 'embed');
    });

    await test('/tempchannel works from inside a forum post', async () => {
        const guild = tempGuild('gc2');
        const made = await temp.createChannel({ guild, member: tm('fown'), type: 'forum', name: 'forumroom' });
        const post = { id: 'thread1', parent: made.channel, isThread: () => true };

        const info = cmdInteraction(guild, post, 'info', { userId: 'fown' });
        await tcCommand.execute(info);
        assert.strictEqual(info.out.replies[0], 'embed');

        let topic;
        made.channel.setTopic = async t => { topic = t; };
        await tcCommand.execute(cmdInteraction(guild, post, 'topic', { userId: 'fown', options: { text: 'Guidelines here' } }));
        assert.strictEqual(topic, 'Guidelines here');
    });

    await test('/tempchannel add, remove and transfer check the target', async () => {
        const guild = tempGuild('gc3');
        const made = await temp.createChannel({ guild, member: tm('town'), type: 'text', name: 'people' });
        made.channel.permissionOverwrites.edit = async (id) => { made.channel.permissionOverwrites.cache.set(id, { id, type: 1, deny: { has: () => false } }); };
        made.channel.permissionOverwrites.delete = async id => { made.channel.permissionOverwrites.cache.delete(id); };
        const run = (sub, member, user, extra = {}) => cmdInteraction(guild, made.channel, sub, { userId: 'town', member, user, ...extra });
        const human = { id: 'h1', bot: false, toString: () => '<@h1>' };

        const notHere = run('add', null, human);
        await tcCommand.execute(notHere);
        assert.ok(/not in this server/.test(notHere.out.replies[0]));

        const bot = run('add', { id: 'b1' }, { id: 'b1', bot: true, toString: () => '<@b1>' });
        await tcCommand.execute(bot);
        assert.ok(/Bots cannot/.test(bot.out.replies[0]));

        const add = run('add', { id: 'h1' }, human);
        await tcCommand.execute(add);
        assert.ok(/can now use/.test(add.out.replies[0]));

        const remove = run('remove', { id: 'h1' }, human);
        await tcCommand.execute(remove);
        assert.ok(/was removed/.test(remove.out.replies[0]));

        const self = run('transfer', { id: 'town' }, { id: 'town', bot: false, toString: () => '<@town>' });
        await tcCommand.execute(self);
        assert.ok(/already owns/.test(self.out.replies[0]));

        const give = run('transfer', { id: 'h1' }, human);
        await tcCommand.execute(give);
        assert.strictEqual(temp.get(made.channel.id).owner_id, 'h1');
    });

    await test('/tempchannel list and setup are for staff only', async () => {
        const guild = tempGuild('gc4');
        const list = cmdInteraction(guild, { id: 'x', isThread: () => false }, 'list');
        await tcCommand.execute(list);
        assert.ok(/Manage Channels/.test(list.out.replies[0]));

        const staffList = cmdInteraction(guild, { id: 'x', isThread: () => false }, 'list', { staff: true });
        await tcCommand.execute(staffList);
        assert.ok(/no temporary channels/.test(staffList.out.replies[0]));

        const setup = cmdInteraction(guild, { id: 'x', isThread: () => false }, 'setup');
        await tcCommand.execute(setup);
        assert.ok(/Manage Server/.test(setup.out.replies[0]));
    });

    // ---- commands ----
    await test('every new command builds valid Discord JSON and has help metadata', () => {
        for (const name of ['invites', 'sticky', 'counters', 'event', 'suggest', 'application', 'levels', 'tempchannel', 'hello', 'autoresponse', 'rep', 'embed', 'test']) {
            const command = require(`../commands/${name}`);
            const json = command.data.toJSON();
            assert.strictEqual(json.name, name);
            assert.ok(json.description.length <= 100, name);
            assert.ok(command.meta?.category, `${name} needs meta.category`);
            assert.ok(command.execute, name);
        }
    });

    await test('/ban accepts a duration and stays valid Discord JSON', () => {
        const json = require('../commands/ban').data.toJSON();
        assert.ok(json.options.some(o => o.name === 'duration' && o.max_length === 20));
        assert.ok(json.options.every(o => o.description.length <= 100));
    });

    await test('no command mentions enabling a module', () => {
        for (const file of fs.readdirSync(path.join(__dirname, '..', 'commands'))) {
            const source = fs.readFileSync(path.join(__dirname, '..', 'commands', file), 'utf8');
            assert.ok(!/\/module\b|module enable/i.test(source), `${file} still mentions modules`);
        }
        assert.ok(!fs.existsSync(path.join(__dirname, '..', 'commands', 'module.js')));
    });

    console.log(`\n${passed}/${passed} passed`);
    process.exit(0);
})().catch(error => {
    console.error(error);
    process.exit(1);
});
