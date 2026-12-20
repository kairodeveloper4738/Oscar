'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, PermissionFlagsBits, ChannelType } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-feedback-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
const feedback = require('../services/feedback');
const ui = require('../services/feedbackUI');
const memberPrefs = require('../services/memberPrefs');
const messageActivity = require('../services/messageActivity');

const DAY = 24 * 3600000;
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { process.exitCode = 1; console.error(`  FAIL  ${name}\n        ${error.stack}`); }
}

// A server with an inbox channel, members, and a client that can look both up.
function world(guildId, { memberCount = 100, dmFails = new Set(), members = ['alice', 'bob'] } = {}) {
    const inbox = [];
    const dms = [];
    const channel = {
        id: 'inbox', isTextBased: () => true,
        send: async p => { inbox.push(p); return { id: `m${inbox.length}`, edit: async () => {} }; },
        messages: { fetch: async () => ({ edit: async () => {} }) }
    };
    const userFor = id => ({
        id, bot: false,
        send: async p => { if (dmFails.has(id)) throw new Error('Cannot send messages to this user'); dms.push({ to: id, ...p }); }
    });
    const memberFor = id => ({ id, user: userFor(id), guild: null });

    const guild = {
        id: guildId, name: 'Test Guild', memberCount,
        channels: { cache: new Collection([['inbox', channel]]) },
        members: { me: { id: 'bot', permissions: { has: () => true } }, fetch: async id => (members.includes(id) ? memberFor(id) : Promise.reject(new Error('Unknown Member'))) },
        roles: { cache: new Collection() }
    };
    guild.members.cache = new Collection();
    for (const id of members) memberFor(id).guild = guild;

    const client = { guilds: { cache: new Collection([[guildId, guild]]) }, users: { fetch: async id => userFor(id) } };
    guild.client = client;
    return { guild, client, inbox, dms, memberFor: id => ({ ...memberFor(id), guild }) };
}

function press(client, guild, customId, { userId = 'alice', values = [], fields = {}, staff = false, inGuild = true } = {}) {
    const out = { replies: [], updates: [], edits: [], modals: [], deferred: false };
    return {
        out, customId, client, user: { id: userId }, values,
        guild: inGuild ? guild : null, guildId: inGuild ? guild.id : null,
        inGuild: () => inGuild,
        memberPermissions: { has: flag => staff && [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ModerateMembers].includes(flag) },
        fields: { getTextInputValue: key => fields[key] ?? '' },
        isMessageComponent: () => !Object.keys(fields).length, isFromMessage: () => true,
        reply: async p => { out.replies.push(p); }, update: async p => { out.updates.push(p); },
        deferUpdate: async () => { out.deferred = true; }, editReply: async p => { out.edits.push(p); },
        showModal: async m => { out.modals.push(m.data.custom_id); }
    };
}

const text = payload => JSON.stringify(payload.embeds?.map(e => e.data ?? e) ?? payload);

(async () => {
    await test('feedback is checked, rate limited, and exit answers are always anonymous', () => {
        const g = 'f1';
        assert.strictEqual(feedback.create({ guildId: g, userId: 'u', rating: 6 }).reason, 'rating');
        assert.strictEqual(feedback.create({ guildId: g, userId: 'u', rating: 0 }).reason, 'rating');

        const first = feedback.create({ guildId: g, userId: 'u', rating: 4, topic: 'events', comment: '  more events please  ', now: NOW });
        assert.ok(first.ok);
        assert.strictEqual(feedback.get(first.id).comment, 'more events please');

        const slow = feedback.create({ guildId: g, userId: 'u', rating: 5, now: NOW + 60000 });
        assert.strictEqual(slow.reason, 'slow');
        assert.ok(feedback.create({ guildId: g, userId: 'u', rating: 5, now: NOW + 11 * 60000 }).ok);

        const exit = feedback.create({ guildId: g, userId: 'gone', kind: 'exit', rating: 2, reason: 'quiet', anonymous: false, now: NOW });
        assert.strictEqual(feedback.get(exit.id).anonymous, 1);

        assert.strictEqual(feedback.setStatus(first.id, 'planned', 'staff', NOW).status, 'planned');
        assert.strictEqual(feedback.setStatus(first.id, 'bogus', 'staff'), null);
    });

    await test('a member can download and delete everything they sent', () => {
        const g = 'f2';
        feedback.create({ guildId: g, userId: 'u', rating: 3, now: NOW });
        feedback.create({ guildId: g, userId: 'other', rating: 4, now: NOW });
        assert.strictEqual(memberPrefs.exportData(g, 'u').feedback.length, 1);
        assert.ok(!('status' in memberPrefs.exportData(g, 'u').feedback[0]));

        const removed = memberPrefs.deleteAll(g, 'u');
        assert.strictEqual(removed.feedback, 1);
        assert.strictEqual(feedback.exportFor(g, 'u').length, 0);
        assert.strictEqual(feedback.exportFor(g, 'other').length, 1, 'other members are untouched');
    });

    await test('the summary shows the average, topics, exit reasons and exit delivery', () => {
        const g = 'f3';
        feedback.create({ guildId: g, userId: 'a', rating: 5, topic: 'events', now: NOW });
        feedback.create({ guildId: g, userId: 'b', rating: 3, topic: 'events', now: NOW });
        feedback.create({ guildId: g, userId: 'c', rating: 4, topic: 'staff', now: NOW });
        feedback.create({ guildId: g, userId: 'd', kind: 'exit', rating: 2, reason: 'quiet', now: NOW });
        feedback.create({ guildId: g, userId: 'e', kind: 'exit', rating: 1, reason: 'quiet', now: NOW });
        feedback.recordDelivery(g, 'exit', true, NOW);
        feedback.recordDelivery(g, 'exit', false, NOW);
        feedback.recordDelivery(g, 'exit', false, NOW);

        const s = feedback.summary(g, 30, NOW + DAY);
        assert.strictEqual(s.total, 5);
        assert.strictEqual(s.average, 3);
        assert.deepStrictEqual(s.topics[0], ['events', 2]);
        assert.deepStrictEqual(s.exitReasons, [['quiet', 2]]);
        assert.deepStrictEqual([s.exitDelivered, s.exitNotDelivered], [1, 2]);
        assert.strictEqual(feedback.summary(g, 30, NOW + 60 * DAY).total, 0, 'older than the window');
    });

    await test('check-ins follow the schedule and skip quiet, new, opted-out and recently asked members', () => {
        const g = 'f4';
        const join = (id, daysAgo) => database.db.prepare('INSERT INTO member_joins(guild_id,user_id,joined_at) VALUES(?,?,?)').run(g, id, NOW - daysAgo * DAY);
        const active = (id, messages = 20, daysAgo = 2) => database.db.prepare(
            'INSERT INTO message_activity_totals(guild_id,user_id,total_messages,last_active_date) VALUES(?,?,?,?)'
        ).run(g, id, messages, messageActivity.dateKey(NOW - daysAgo * DAY));

        join('new', 3); active('new');                 // too new
        join('ready', 10); active('ready');             // first check-in is due
        join('quiet', 10); active('quiet', 2);          // not enough messages
        join('gone-quiet', 10); active('gone-quiet', 20, 60); // not active lately
        join('optout', 10); active('optout');
        join('second', 40); active('second');
        join('recent', 40); active('recent');
        join('third', 200); active('third');

        feedback.optOut(g, 'optout');
        feedback.patchState(g, 'second', { checkins_sent: 1, last_asked_at: NOW - 33 * DAY });
        feedback.patchState(g, 'recent', { checkins_sent: 1, last_asked_at: NOW - 5 * DAY });
        feedback.patchState(g, 'third', { checkins_sent: 2, last_asked_at: NOW - 95 * DAY });

        assert.deepStrictEqual(feedback.dueForCheckin(g, 500, { now: NOW }).sort(), ['ready', 'second', 'third']);
        assert.deepStrictEqual(feedback.dueForCheckin(g, 29, { now: NOW }), [], 'a server under 30 members is never asked');
        assert.strictEqual(feedback.dueForCheckin(g, 500, { now: NOW, limit: 1 }).length, 1);
    });

    await test('the welcome DM respects the setting, DM choices, repeats and closed DMs', async () => {
        const w = world('f5', { dmFails: new Set(['closed']), members: ['alice', 'closed', 'quietone'] });

        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('alice'), NOW), false, 'off until staff turn it on');

        feedback.setSetting('f5', 'enabled', true);
        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('alice'), NOW), true);
        assert.strictEqual(w.dms.length, 1);
        const buttons = w.dms[0].components[0].toJSON().components.map(c => c.custom_id);
        assert.deepStrictEqual(buttons, ['oscar_fb:go:f5', 'oscar_fb:ask:f5']);

        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('alice'), NOW + DAY), false, 'not twice in a week');
        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('alice'), NOW + 8 * DAY), true);

        memberPrefs.set('f5', 'quietone', { dm_level: 'never' });
        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('quietone'), NOW), false);

        assert.strictEqual(await ui.sendWelcomeDm(w.memberFor('closed'), NOW), false, 'closed DMs are quiet');
        assert.strictEqual(database.db.prepare("SELECT failed FROM feedback_delivery WHERE guild_id='f5' AND kind='welcome'").get().failed, 1);

        feedback.setSetting('f5', 'welcome_dm', false);
        assert.strictEqual(await ui.sendWelcomeDm({ ...w.memberFor('bob'), user: { id: 'bob', bot: false, send: async () => {} } }, NOW), false);
    });

    await test('a member can walk from the DM button to a sent, named or anonymous response', async () => {
        const w = world('f6');
        feedback.setSetting('f6', 'enabled', true);
        feedback.setSetting('f6', 'inbox_channel_id', 'inbox');
        feedback.setSetting('f6', 'ping_role_id', 'role9');

        const go = press(w.client, w.guild, 'oscar_fb:go:f6', { inGuild: false });
        await ui.handle(go);
        assert.strictEqual(go.out.updates[0].components[0].toJSON().components.length, 5);

        const rate = press(w.client, w.guild, 'oscar_fb:r:f6:4', { inGuild: false });
        await ui.handle(rate);
        assert.strictEqual(rate.out.updates[0].components[0].toJSON().components[0].options.length, 6);

        const topic = press(w.client, w.guild, 'oscar_fb:t:f6:4', { inGuild: false, values: ['events'] });
        await ui.handle(topic);
        const final = topic.out.updates[0].components[0].toJSON().components.map(c => c.custom_id);
        assert.deepStrictEqual(final, ['oscar_fb:a:f6:4:events:1', 'oscar_fb:c:f6:4:events:0', 'oscar_fb:s:f6:4:events:0']);

        const send = press(w.client, w.guild, 'oscar_fb:s:f6:4:events:0', { inGuild: false });
        await ui.handle(send);
        assert.match(text(send.out.updates[0]), /Thank you/);
        assert.strictEqual(w.inbox.length, 1);
        assert.strictEqual(w.inbox[0].content, '<@&role9>');
        assert.match(text(w.inbox[0]), /<@alice>/, 'named feedback shows the member');

        const again = press(w.client, w.guild, 'oscar_fb:s:f6:5:staff:1', { inGuild: false });
        await ui.handle(again);
        assert.match(again.out.replies[0].content, /Please wait/);

        const comment = press(w.client, w.guild, 'oscar_fb:cm:f6:5:staff:1', { userId: 'bob', inGuild: false, fields: { text: 'The mods are great' } });
        await ui.handle(comment);
        assert.strictEqual(w.inbox.length, 2);
        const anonymous = text(w.inbox[1]);
        assert.match(anonymous, /Anonymous/);
        assert.match(anonymous, /The mods are great/);
        assert.ok(!anonymous.includes('bob'), 'staff never see who sent it');
    });

    await test('feedback needs the feature on, and the sender still in the server', async () => {
        const w = world('f7', { members: ['alice'] });
        const off = press(w.client, w.guild, 'oscar_fb:go:f7', { inGuild: false });
        await ui.handle(off);
        assert.match(off.out.replies[0].content, /not turned on/);

        feedback.setSetting('f7', 'enabled', true);
        const stranger = press(w.client, w.guild, 'oscar_fb:go:f7', { userId: 'ghost', inGuild: false });
        await ui.handle(stranger);
        assert.match(stranger.out.replies[0].content, /not in this server/);
    });

    await test('staff set a status and reply, and anonymous members stay anonymous', async () => {
        const w = world('f8');
        feedback.setSetting('f8', 'enabled', true);
        feedback.setSetting('f8', 'inbox_channel_id', 'inbox');
        const made = feedback.create({ guildId: 'f8', userId: 'alice', rating: 2, topic: 'staff', comment: 'too slow', anonymous: true, now: NOW });

        const denied = press(w.client, w.guild, `oscar_fb:st:${made.id}:planned`);
        await ui.handle(denied);
        assert.match(denied.out.replies[0].content, /Only staff/);

        const set = press(w.client, w.guild, `oscar_fb:st:${made.id}:planned`, { staff: true, userId: 'mod' });
        await ui.handle(set);
        const updated = text(set.out.updates[0]);
        assert.match(updated, /Planned, set by <@mod>/);
        assert.ok(!updated.includes('alice'), 'the anonymous sender is not shown');

        const open = press(w.client, w.guild, `oscar_fb:rp:${made.id}`, { staff: true });
        await ui.handle(open);
        assert.deepStrictEqual(open.out.modals, [`oscar_fb:rpm:${made.id}`]);

        const reply = press(w.client, w.guild, `oscar_fb:rpm:${made.id}`, { staff: true, fields: { text: 'We added another mod.' } });
        await ui.handle(reply);
        assert.match(reply.out.replies[0].content, /was sent/);
        assert.strictEqual(w.dms[0].to, 'alice');
        assert.match(text(w.dms[0]), /We added another mod/);
        assert.match(text(w.dms[0]), /\*\*You wrote:\*\* too slow/);

        const closed = world('f9', { dmFails: new Set(['alice']) });
        feedback.setSetting('f9', 'enabled', true);
        const m2 = feedback.create({ guildId: 'f9', userId: 'alice', rating: 3, now: NOW });
        const failed = press(closed.client, closed.guild, `oscar_fb:rpm:${m2.id}`, { staff: true, fields: { text: 'Hello' } });
        await ui.handle(failed);
        assert.match(failed.out.replies[0].content, /closed DMs/);
    });

    await test('the exit survey goes only to people who left on their own, once, and never retries', async () => {
        const w = world('f10', { dmFails: new Set(['unreachable']), members: ['alice', 'kicked', 'unreachable'] });
        feedback.setSetting('f10', 'enabled', true);

        assert.strictEqual(await ui.sendExitSurvey(w.memberFor('kicked'), { kind: 'kick' }, NOW), false);
        assert.strictEqual(await ui.sendExitSurvey(w.memberFor('alice'), { kind: 'ban' }, NOW), false);
        assert.strictEqual(await ui.sendExitSurvey(w.memberFor('alice'), { kind: 'left' }, NOW), true);
        assert.strictEqual(await ui.sendExitSurvey(w.memberFor('alice'), { kind: 'left' }, NOW + 1000), false, 'not twice in a day');
        assert.strictEqual(await ui.sendExitSurvey(w.memberFor('unreachable'), { kind: 'left' }, NOW), false);

        const stats = feedback.summary('f10', 30, Date.now());
        assert.strictEqual(database.db.prepare("SELECT sent, failed FROM feedback_delivery WHERE guild_id='f10' AND kind='exit'").get().failed, 1);
        assert.ok(stats);

        // The member answers from the DM, even though they are no longer in the server.
        const rate = press(w.client, w.guild, 'oscar_fb:xr:f10:2', { inGuild: false });
        await ui.handle(rate);
        const reason = press(w.client, w.guild, 'oscar_fb:xs:f10:2', { inGuild: false, values: ['quiet'] });
        await ui.handle(reason);
        assert.match(text(reason.out.updates[0]), /Too quiet/);

        feedback.setSetting('f10', 'inbox_channel_id', 'inbox');
        const send = press(w.client, w.guild, 'oscar_fb:xm:f10:2:quiet', { userId: 'left-member', inGuild: false, fields: { text: 'More voice nights' } });
        await ui.handle(send);
        assert.strictEqual(w.inbox.length, 1);
        assert.match(text(w.inbox[0]), /Left the server/);
        assert.match(text(w.inbox[0]), /More voice nights/);
        assert.ok(!text(w.inbox[0]).includes('left-member'));
    });

    await test('check-ins go only to members who chose everything, one at a time, and can be turned off for good', async () => {
        const g = 'f11';
        const w = world(g, { memberCount: 200, members: ['yes', 'default', 'nodm'], dmFails: new Set(['nodm']) });
        feedback.setSetting(g, 'enabled', true);

        const join = id => {
            database.db.prepare('INSERT INTO member_joins(guild_id,user_id,joined_at) VALUES(?,?,?)').run(g, id, NOW - 20 * DAY);
            database.db.prepare('INSERT INTO message_activity_totals(guild_id,user_id,total_messages,last_active_date) VALUES(?,?,?,?)').run(g, id, 30, messageActivity.dateKey(NOW - DAY));
        };
        for (const id of ['yes', 'default', 'nodm']) join(id);
        memberPrefs.set(g, 'yes', { dm_level: 'everything' });
        memberPrefs.set(g, 'nodm', { dm_level: 'everything' });

        const sent = await ui.tickCheckins(w.client, { now: NOW, delayMs: 0 });
        assert.strictEqual(sent, 1);
        assert.deepStrictEqual(w.dms.map(d => d.to), ['yes']);
        assert.strictEqual(feedback.state(g, 'yes').checkins_sent, 1);
        assert.strictEqual(feedback.state(g, 'nodm').checkins_sent, 1, 'a closed DM still counts as asked, so it is not retried');
        assert.strictEqual(feedback.state(g, 'default').checkins_sent, 0);
        assert.deepStrictEqual(w.dms[0].components[1].toJSON().components.map(c => c.custom_id), [`oscar_fb:no:${g}`]);

        assert.strictEqual(await ui.tickCheckins(w.client, { now: NOW + DAY, delayMs: 0 }), 0, 'nobody is asked twice in 30 days');

        const stop = press(w.client, w.guild, `oscar_fb:no:${g}`, { userId: 'yes', inGuild: false });
        await ui.handle(stop);
        assert.strictEqual(feedback.state(g, 'yes').opted_out, 1);

        const rating = press(w.client, w.guild, `oscar_fb:cr:${g}:5`, { userId: 'yes', inGuild: false });
        feedback.setSetting(g, 'inbox_channel_id', 'inbox');
        await ui.handle(rating);
        assert.match(text(w.inbox[0]), /Check-in/);
        assert.match(text(w.inbox[0]), /Anonymous/);
        const entry = database.db.prepare("SELECT id FROM feedback_responses WHERE guild_id=? AND kind='checkin'").get(g);

        const addComment = press(w.client, w.guild, `oscar_fb:acm:${entry.id}`, { userId: 'yes', inGuild: false, fields: { text: 'Love the events' } });
        await ui.handle(addComment);
        assert.strictEqual(feedback.get(entry.id).comment, 'Love the events');
        const other = press(w.client, w.guild, `oscar_fb:acm:${entry.id}`, { userId: 'someone-else', inGuild: false, fields: { text: 'hijack' } });
        await ui.handle(other);
        assert.strictEqual(feedback.get(entry.id).comment, 'Love the events', 'only the author can add to a response');
    });

    await test('settings need Manage Server, turn feedback on with an inbox and keep numbers in range', async () => {
        const w = world('f12');
        const denied = press(w.client, w.guild, 'oscar_fb:cfgwelcome', { staff: false });
        await ui.handle(denied);
        assert.match(denied.out.replies[0].content, /Manage Server/);

        const admin = id => press(w.client, w.guild, id, { staff: true, values: id === 'oscar_fb:cfginbox' ? ['inbox'] : [] });
        await ui.handle(admin('oscar_fb:cfginbox'));
        assert.strictEqual(feedback.isEnabled('f12'), true);
        assert.strictEqual(feedback.settings('f12').inbox_channel_id, 'inbox');

        await ui.handle(admin('oscar_fb:cfgwelcome'));
        assert.strictEqual(feedback.settings('f12').welcome_dm, false);

        const bad = press(w.client, w.guild, 'oscar_fb:cfgkeepm', { staff: true, fields: { days: '5' } });
        await ui.handle(bad);
        assert.match(bad.out.replies[0].content, /30 to 730/);
        const good = press(w.client, w.guild, 'oscar_fb:cfgkeepm', { staff: true, fields: { days: '90' } });
        await ui.handle(good);
        assert.strictEqual(feedback.settings('f12').retention_days, 90);

        const clear = press(w.client, w.guild, 'oscar_fb:cfginbox', { staff: true, values: [] });
        await ui.handle(clear);
        assert.strictEqual(feedback.isEnabled('f12'), false);
    });

    await test('quick setup creates a private inbox that only staff roles can read', async () => {
        const created = [];
        const staff = { id: 'staffrole', managed: false, permissions: { has: f => f === PermissionFlagsBits.ManageGuild } };
        const member = { id: 'plain', managed: false, permissions: { has: () => false } };
        const guild = {
            id: 'f13', name: 'G', memberCount: 10,
            members: { me: { id: 'bot', permissions: { has: () => true } } },
            roles: { cache: new Collection([['staffrole', staff], ['plain', member]]) },
            channels: { create: async o => { created.push(o); return { id: 'newinbox', toString: () => '#feedback-inbox' }; } }
        };
        guild.roles.cache.filter = Collection.prototype.filter;

        const done = await ui.quickSetup(guild);
        assert.ok(done.ok);
        assert.strictEqual(created[0].type, ChannelType.GuildText);
        const overwrites = created[0].permissionOverwrites;
        assert.deepStrictEqual(overwrites[0], { id: 'f13', deny: [PermissionFlagsBits.ViewChannel] });
        assert.ok(overwrites.some(o => o.id === 'staffrole'));
        assert.ok(!overwrites.some(o => o.id === 'plain'));
        assert.strictEqual(feedback.settings('f13').inbox_channel_id, 'newinbox');

        const noPerms = { ...guild, members: { me: { permissions: { has: () => false } } } };
        assert.match((await ui.quickSetup(noPerms)).text, /Manage Channels/);
    });

    await test('old answers are removed after the retention period', () => {
        const g = 'f14';
        feedback.setSetting(g, 'retention_days', 60);
        feedback.create({ guildId: g, userId: 'u1', rating: 4, now: NOW - 100 * DAY });
        feedback.create({ guildId: g, userId: 'u2', rating: 4, now: NOW - 10 * DAY });
        assert.strictEqual(feedback.cleanup(NOW), 1);
        assert.strictEqual(database.db.prepare('SELECT COUNT(*) AS n FROM feedback_responses WHERE guild_id=?').get(g).n, 1);
    });

    await test('/me offers feedback only when the server turned it on', () => {
        const meUI = require('../services/meUI');
        const labels = guild => meUI.home(guild, { id: 'u' }).components.flatMap(r => r.toJSON().components.map(c => c.label));
        assert.ok(!labels({ id: 'f15', name: 'G' }).includes('Share feedback'));
        feedback.setSetting('f15', 'enabled', true);
        assert.ok(labels({ id: 'f15', name: 'G' }).includes('Share feedback'));
    });

    console.log(`\n${passed} passed`);
})();
