'use strict';

// Standalone tests for the leave log and the detailed join card.
// Run with: node tests/leaveLog.test.js
//
// Covers: telling a normal leave from a kick or a ban through the audit
// log (including bans made with Oscar's own commands), the goodbye card
// for each kind of departure, invite source and code, roles, returning
// members, the join card extras, no emoji, no buttons or footer, /leavers,
// /goodbye preview and /test goodbye.
// Uses a throwaway sqlite file and a fake Discord (no network).

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { AuditLogEvent, Collection, MessageFlags } = require('discord.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-leavelog-test-'));
process.env.OSCAR_TEST_DB_PATH = path.join(tmp, 'test.sqlite');
process.env.DATA_DIR = tmp;

const db = require('../services/database');
const welcome = require('../services/welcome');
const departures = require('../services/departures');
const emojis = require('../safety/src/utils/emojis');
const leavers = require('../commands/leavers');
const greeting = require('../utils/greetingCommand');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

// Fakes

function fakeChannel(id) {
    const sent = [];

    return {
        id,
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        send: async payload => { sent.push(payload); return payload; },
        _sent: sent
    };
}

// audit: { ban: [entries], kick: [entries], late: { afterCalls, type, entry }, fail: bool }
function fakeGuild(id, { audit = {}, canAudit = true, channels = {}, name } = {}) {
    const state = { calls: 0 };

    const guild = {
        id,
        name: name || `Guild ${id}`,
        client: { user: { id: 'oscar-bot' } },
        channels: { cache: new Map(Object.entries(channels)) },
        members: {
            cache: new Map(),
            me: { id: 'oscar-bot', permissions: { has: () => canAudit } }
        },
        roles: { cache: new Map() },
        _state: state,

        fetchAuditLogs: async ({ type }) => {
            state.calls++;

            if (audit.fail) {
                throw new Error('Missing Access');
            }

            const key = type === AuditLogEvent.MemberBanAdd ? 'ban' : 'kick';
            const list = [...(audit[key] || [])];

            if (audit.late && audit.late.type === key && state.calls >= audit.late.afterCalls) {
                list.push(audit.late.entry);
            }

            return { entries: new Map(list.map((entry, i) => [String(i), entry])) };
        }
    };

    return guild;
}

const entry = (targetId, executorId, reason, ageMs = 500) => ({
    targetId,
    executorId,
    reason,
    createdTimestamp: Date.now() - ageMs
});

function fakeMember(guild, id, { username = 'leaver', nickname, joinedTimestamp, roles = [], bot = false, created = NOW - 400 * DAY } = {}) {
    const cache = new Collection(roles.map(r => [r.id, r]));

    return {
        id,
        guild,
        nickname,
        joinedTimestamp,
        roles: { cache },
        user: {
            id,
            username,
            bot,
            createdTimestamp: created,
            displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/1.png',
            toString: () => `<@${id}>`
        },
        toString: () => `<@${id}>`
    };
}

function cardOf(payload) {
    const json = payload.components[0].toJSON();
    const texts = [];

    const walk = node => {
        if (node.content) texts.push(node.content);
        (node.components || []).forEach(walk);
        if (node.accessory) walk(node.accessory);
    };

    walk(json);

    return { json, text: texts.join('\n') };
}

function setupGoodbye(guildId, guildOptions = {}) {
    const channel = fakeChannel(`ch-${guildId}`);
    const guild = fakeGuild(guildId, { ...guildOptions, channels: { [channel.id]: channel } });

    db.setGuild(guildId, 'goodbye_channel_id', channel.id);
    db.setGuild(guildId, 'goodbye_enabled', 1);

    return { guild, channel };
}

function setupWelcome(guildId) {
    const channel = fakeChannel(`wc-${guildId}`);
    const guild = fakeGuild(guildId, { channels: { [channel.id]: channel } });

    db.setGuild(guildId, 'welcome_channel_id', channel.id);
    db.setGuild(guildId, 'welcome_enabled', 1);

    return { guild, channel };
}

const quick = { attempts: 1, retryMs: 0 };

// How someone left

test('a normal leave is told apart from a removal', async () => {
    const guild = fakeGuild('d1');
    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), quick);

    assert.strictEqual(result.kind, 'left');
});

test('a kick shows who did it and why', async () => {
    const guild = fakeGuild('d2', { audit: { kick: [entry('u1', 'mod9', 'Spamming links')] } });
    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), quick);

    assert.strictEqual(result.kind, 'kick');
    assert.strictEqual(result.moderatorId, 'mod9');
    assert.strictEqual(result.reason, 'Spamming links');
});

test('a ban shows who did it and why, and wins over an older kick', async () => {
    const guild = fakeGuild('d3', {
        audit: { ban: [entry('u1', 'mod7', 'Raiding')], kick: [entry('u1', 'mod1', 'Earlier')] }
    });
    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), quick);

    assert.strictEqual(result.kind, 'ban');
    assert.strictEqual(result.moderatorId, 'mod7');
    assert.strictEqual(result.reason, 'Raiding');
});

test('audit entries for other people or older than 30 seconds are ignored', async () => {
    const guild = fakeGuild('d4', {
        audit: { kick: [entry('someone-else', 'mod1', 'x'), entry('u1', 'mod1', 'old', 60000)] }
    });

    assert.strictEqual((await departures.resolveDeparture(fakeMember(guild, 'u1'), quick)).kind, 'left');
});

test('an audit entry that shows up a moment late is still found', async () => {
    const guild = fakeGuild('d5', {
        audit: { late: { type: 'kick', afterCalls: 3, entry: entry('u1', 'mod2', 'Late entry') } }
    });
    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), { attempts: 3, retryMs: 0 });

    assert.strictEqual(result.kind, 'kick');
    assert.strictEqual(result.reason, 'Late entry');
});

test('a ban made with /ban reports the staff member and case, not Oscar', async () => {
    const guild = fakeGuild('d6', { audit: { ban: [entry('u1', 'oscar-bot', 'Bot reason')] } });

    db.addCase('d6', 'u1', 'staff42', 'TEMPBAN', 'Evading a mute', 3 * DAY);

    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), quick);

    assert.strictEqual(result.kind, 'ban');
    assert.strictEqual(result.action, 'TEMPBAN');
    assert.strictEqual(result.moderatorId, 'staff42');
    assert.strictEqual(result.reason, 'Evading a mute');
    assert.strictEqual(result.banMs, 3 * DAY);
    assert.ok(result.caseId > 0);
    assert.strictEqual(result.automatic, false);
});

test('a ban by Oscar with no staff case is reported as automatic', async () => {
    const guild = fakeGuild('d7', { audit: { ban: [entry('u1', 'oscar-bot', 'Honeypot triggered')] } });
    const result = await departures.resolveDeparture(fakeMember(guild, 'u1'), quick);

    assert.strictEqual(result.kind, 'ban');
    assert.strictEqual(result.automatic, true);
    assert.strictEqual(result.reason, 'Honeypot triggered');
});

test('without View Audit Log, or if the lookup fails, the result is unknown', async () => {
    const blind = fakeGuild('d8', { canAudit: false });
    assert.strictEqual((await departures.resolveDeparture(fakeMember(blind, 'u1'), quick)).kind, 'unknown');
    assert.strictEqual(blind._state.calls, 0, 'no audit request without permission');

    const broken = fakeGuild('d9', { audit: { fail: true } });
    assert.strictEqual((await departures.resolveDeparture(fakeMember(broken, 'u1'), quick)).kind, 'unknown');
});

// The goodbye card

test('a normal leave card has the full set of details and long text', async () => {
    const { guild, channel } = setupGoodbye('c1');

    db.setGuild('c1', 'goodbye_message', null);
    departures.recordJoin('c1', 'u1', { joinedAt: NOW - 7 * DAY, source: 'invite', inviterId: 'inv1', code: 'abc123' });
    db.recordInviteJoin('c1', 'u1', 'inv1', 'abc123');

    const member = fakeMember(guild, 'u1', {
        username: 'inderveer7',
        nickname: 'Inder',
        joinedTimestamp: NOW - 7 * DAY,
        roles: [{ id: 'r1', position: 2 }, { id: 'r2', position: 9 }, { id: 'c1', position: 0 }]
    });

    assert.strictEqual(await welcome.handleLeave(member, quick), true);

    const payload = channel._sent[0];
    const { json, text } = cardOf(payload);

    assert.strictEqual(payload.content, undefined);
    assert.ok(payload.flags & MessageFlags.IsComponentsV2);
    assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
    assert.strictEqual(json.accent_color, undefined);
    assert.ok(text.startsWith('## Goodbye from Guild c1'));
    assert.ok(text.includes('**inderveer7** has left **Guild c1**.'));
    assert.ok(text.includes('They were a member for 7 days.'));
    assert.ok(text.includes("They originally joined through <@inv1>'s invite."));

    for (const label of [
        '**Member**', '**Nickname**', '**Account created**', '**Joined server**', '**Left server**',
        '**Time in server**', '**Departure**', '**Invited by**', '**Invite code**', '**Their invites**',
        '**Roles (2)**', '**Highest role**'
    ]) {
        assert.ok(text.includes(label), `${label} is on the card`);
    }

    assert.ok(text.includes('Left on their own'));
    assert.ok(text.includes('<@&r2> <@&r1>'), 'roles listed highest first, @everyone left out');
    assert.ok(text.includes('`abc123`'));
    assert.ok(!text.includes('**Moderator**') && !text.includes('**Reason**'), 'no moderator lines for a normal leave');
    assert.ok(!text.includes('-#'), 'no footer');
    assert.ok(text.split('\n')[1].length > 100, 'the opening text is long enough to span the card');
});

test('a kick card shows the moderator, the reason and a kick headline', async () => {
    const { guild, channel } = setupGoodbye('c2', { audit: { kick: [entry('u1', 'mod9', 'Posting invites')] } });

    await welcome.handleLeave(fakeMember(guild, 'u1', { joinedTimestamp: NOW - 2 * DAY }), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('was kicked from **Guild c2**'));
    assert.ok(text.includes('They were kicked by <@mod9>.'));
    assert.ok(/\*\*Departure\*\* Kicked/.test(text));
    assert.ok(text.includes('**Moderator** <@mod9>'));
    assert.ok(text.includes('**Reason** Posting invites'));
});

test('a ban card shows the moderator, case, length and reason', async () => {
    const { guild, channel } = setupGoodbye('c3', { audit: { ban: [entry('u1', 'oscar-bot', 'x')] } });

    db.addCase('c3', 'u1', 'staff5', 'TEMPBAN', 'Harassment', 2 * DAY);

    await welcome.handleLeave(fakeMember(guild, 'u1', { joinedTimestamp: NOW - 30 * DAY }), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('was temporarily banned from'));
    assert.ok(/\*\*Departure\*\* Temporarily banned for 2 days/.test(text));
    assert.ok(text.includes('**Moderator** <@staff5>'));
    assert.ok(text.includes('**Case** #'));
    assert.ok(text.includes('**Reason** Harassment'));
});

test('an automatic ban says it was Oscar protection and a missing reason is stated', async () => {
    const { guild, channel } = setupGoodbye('c4', { audit: { ban: [entry('u1', 'oscar-bot', null)] } });

    await welcome.handleLeave(fakeMember(guild, 'u1'), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('**Moderator** Oscar protection (automatic)'));
    assert.ok(text.includes('**Reason** No reason provided'));
});

test('without audit access the card says it cannot tell, and does not claim a leave', async () => {
    const { guild, channel } = setupGoodbye('c5', { canAudit: false });

    await welcome.handleLeave(fakeMember(guild, 'u1'), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('Left or was removed'));
    assert.ok(text.includes('View Audit Log'));
});

test('invite source: vanity link, and "Not recorded" when nothing is known', async () => {
    const { guild, channel } = setupGoodbye('c6');

    departures.recordJoin('c6', 'v1', { source: 'vanity', code: 'mycode' });

    await welcome.handleLeave(fakeMember(guild, 'v1'), quick);
    await welcome.handleLeave(fakeMember(guild, 'n1'), quick);

    const vanity = cardOf(channel._sent[0]).text;
    const unknown = cardOf(channel._sent[1]).text;

    assert.ok(vanity.includes('**Joined through** The server\'s custom invite link'));
    assert.ok(unknown.includes('**Invited by** Not recorded'));
});

test('members from before join records still show their inviter from the older invite table', async () => {
    const { guild, channel } = setupGoodbye('c7');

    db.recordInviteJoin('c7', 'old1', 'inv5', 'oldcode');

    await welcome.handleLeave(fakeMember(guild, 'old1'), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('**Invited by** <@inv5>'));
    assert.ok(text.includes('`oldcode`'));
});

test('a returning member is recognised on the second leave and the second join', async () => {
    const { guild, channel } = setupGoodbye('c8', { audit: {} });
    const w = setupWelcome('c8');
    guild.channels.cache.set(w.channel.id, w.channel);
    db.setGuild('c8', 'welcome_channel_id', w.channel.id);
    db.setGuild('c8', 'welcome_enabled', 1);

    await welcome.handleLeave(fakeMember(guild, 'r1', { joinedTimestamp: NOW - DAY }), quick);
    assert.ok(!cardOf(channel._sent[0]).text.includes('**Returning member**'), 'first leave is not a return');

    await welcome.handleJoin(fakeMember(guild, 'r1'), {});
    const joinText = cardOf(w.channel._sent[0]).text;

    assert.ok(joinText.includes('Welcome back, you were last here'));
    assert.ok(joinText.includes('**Returning member** Left 1 time before'));

    await welcome.handleLeave(fakeMember(guild, 'r1', { joinedTimestamp: NOW - 1000 }), quick);

    assert.ok(cardOf(channel._sent[1]).text.includes('**Returning member** Had left 1 time before'));
    assert.strictEqual(departures.departureCount('c8', 'r1'), 2);
});

test('the card lists at most ten roles, and shows activity and record when there are any', async () => {
    const { guild, channel } = setupGoodbye('c9');
    const roles = Array.from({ length: 13 }, (_, i) => ({ id: `role${i}`, position: i + 1 }));

    db.addXP?.('c9', 'u1', 0);
    db.db.prepare('INSERT OR REPLACE INTO xp_users(guild_id,user_id,xp,level,messages,last_xp) VALUES(?,?,?,?,?,?)').run('c9', 'u1', 4000, 12, 1204, 0);
    db.addWarning?.('c9', 'u1', 'mod', 'spam');
    db.addCase('c9', 'u1', 'mod', 'WARN', 'spam', 0);

    await welcome.handleLeave(fakeMember(guild, 'u1', { roles }), quick);

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('**Roles (13)**'));
    assert.ok(text.includes('+3 more'));
    assert.ok(text.includes('**Activity** Level 12 · 1,204 messages'));
    assert.ok(text.includes('**Record**'));
});

test('a custom goodbye message can use {duration}, {reason} and {moderator}', async () => {
    const { guild, channel } = setupGoodbye('c10', { audit: { kick: [entry('u1', 'mod3', 'Too loud')] } });

    db.setGuild('c10', 'goodbye_message', '{username} stayed {duration}; {moderator} said: {reason}');

    await welcome.handleLeave(fakeMember(guild, 'u1', { username: 'sam', joinedTimestamp: NOW - 3 * DAY }), quick);

    assert.ok(cardOf(channel._sent[0]).text.includes('sam stayed 3 days; <@mod3> said: Too loud'));
});

test('goodbye records the departure even when the goodbye message is switched off', async () => {
    const { guild } = setupGoodbye('c11', { audit: { ban: [entry('u1', 'mod1', 'Scam')] } });

    db.setGuild('c11', 'goodbye_enabled', 0);

    assert.strictEqual(await welcome.handleLeave(fakeMember(guild, 'u1', { username: 'scammer' }), quick), false);

    const [row] = departures.recent('c11');

    assert.strictEqual(row.kind, 'ban');
    assert.strictEqual(row.username, 'scammer');
    assert.strictEqual(row.moderator_id, 'mod1');
    assert.strictEqual(row.reason, 'Scam');
});

// The join card

test('the join card flags a brand new account and records the join', async () => {
    const { guild, channel } = setupWelcome('j1');

    await welcome.handleJoin(fakeMember(guild, 'n1', { created: NOW - 2 * DAY }), {
        invite: { inviterId: 'inv1', invites: 3, code: 'zzz', uses: 5 }
    });

    const { text } = cardOf(channel._sent[0]);

    assert.ok(text.includes('**New account** Only 2 days old'));
    assert.ok(text.includes('**Invited by** <@inv1> · `inv1`'));
    assert.ok(text.includes('**Invite code** `zzz` · used 5 times'));

    const stored = departures.joinOf('j1', 'n1');
    assert.strictEqual(stored.source, 'invite');
    assert.strictEqual(stored.inviter_id, 'inv1');
    assert.strictEqual(stored.code, 'zzz');
});

test('an old account gets no new-account line; a bot shows who added it', async () => {
    const { guild, channel } = setupWelcome('j2');

    await welcome.handleJoin(fakeMember(guild, 'o1'), {});
    await welcome.handleJoin(fakeMember(guild, 'b1', { bot: true }), { addedBy: 'adder1' });

    assert.ok(!cardOf(channel._sent[0]).text.includes('New account'));
    assert.ok(cardOf(channel._sent[1]).text.includes('**Bot** Added by <@adder1>'));
    assert.strictEqual(departures.joinOf('j2', 'b1').added_by, 'adder1');
});

test('the join is recorded even when the welcome is switched off', async () => {
    const guild = fakeGuild('j3');

    assert.strictEqual(await welcome.handleJoin(fakeMember(guild, 'u1'), { invite: { vanity: true, code: 'vv' } }), false);
    assert.strictEqual(departures.joinOf('j3', 'u1').source, 'vanity');
});

// No buttons

test('the cards carry no buttons or other footer row', async () => {
    const { guild, channel } = setupGoodbye('b1');
    const w = setupWelcome('b1w');

    await welcome.handleLeave(fakeMember(guild, 'u77'), quick);
    await welcome.handleJoin(fakeMember(w.guild, 'u78'), {});

    for (const payload of [channel._sent[0], w.channel._sent[0]]) {
        const { json } = cardOf(payload);
        const last = json.components[json.components.length - 1];

        assert.strictEqual(last.type, 10, 'the card ends on text');
        assert.ok(!json.components.some(c => c.type === 1), 'no action row');
        assert.ok(!JSON.stringify(json).includes('oscar_greet'), 'no button ids');
    }
});

// Commands

function runLeavers(guildId, sub, options = {}) {
    let replied;

    const interaction = {
        guild: { id: guildId, members: { cache: new Map() } },
        member: { id: 'staff', roles: { cache: new Collection() }, permissions: { has: () => true } },
        options: {
            getSubcommand: () => sub,
            getString: k => options[k] ?? null,
            getInteger: k => options[k] ?? null,
            getUser: () => options.user
        },
        reply: async payload => { replied = payload; }
    };

    return leavers.execute(interaction).then(() => replied);
}

test('/leavers recent, user and stats read the recorded departures', async () => {
    for (const [id, kind] of [['x1', 'left'], ['x2', 'kick'], ['x3', 'ban']]) {
        departures.record({
            guildId: 'l1', userId: id, username: `name-${id}`, leftAt: NOW - 1000, joinedAt: NOW - 2 * DAY,
            kind, moderatorId: kind === 'left' ? null : 'modA', inviterId: 'invZ'
        });
    }

    const all = JSON.stringify((await runLeavers('l1', 'recent')).embeds[0].toJSON());
    assert.ok(all.includes('name-x1') && all.includes('name-x2') && all.includes('name-x3'));

    const bans = JSON.stringify((await runLeavers('l1', 'recent', { type: 'ban' })).embeds[0].toJSON());
    assert.ok(bans.includes('name-x3') && !bans.includes('name-x1'));

    const user = JSON.stringify((await runLeavers('l1', 'user', { user: { id: 'x2', toString: () => '<@x2>' } })).embeds[0].toJSON());
    assert.ok(user.includes('Kicked'));

    const stats = (await runLeavers('l1', 'stats', { days: 7 })).embeds[0].toJSON();
    const statsText = JSON.stringify(stats);
    assert.ok(statsText.includes('"name":"Kicked","value":"1"'));
    assert.ok(statsText.includes('<@invZ> · 3'));
    assert.ok(/1 day 23 hours|2 days/.test(statsText), 'average time in server');
});

test('/goodbye preview can show a kick or a ban without removing anyone', async () => {
    const command = greeting.create('goodbye');

    assert.ok(command.data.toJSON().options.find(o => o.name === 'preview').options.some(o => o.name === 'type'));

    let replied;
    const guild = fakeGuild('pv1');
    const invoker = fakeMember(guild, 'admin1', { username: 'boss', joinedTimestamp: NOW - 5 * DAY });
    invoker.permissions = { has: () => true };

    await command.execute({
        guild,
        member: invoker,
        options: { getSubcommand: () => 'preview', getString: () => 'ban' },
        reply: async payload => { replied = payload; }
    });

    const { text } = cardOf({ components: [replied.components[0]] });

    assert.ok(replied.flags & MessageFlags.Ephemeral);
    assert.ok(text.includes('was banned from'));
    assert.ok(text.includes('**Reason** Example reason shown in the preview'));
    assert.strictEqual(departures.departureCount('pv1', 'admin1'), 0, 'a preview is never recorded');
});

test('/test goodbye posts a kick or a ban to the goodbye channel', async () => {
    const testCommand = require('../commands/test');
    const { guild, channel } = setupGoodbye('t1');
    const invoker = fakeMember(guild, 'admin1', { username: 'boss', joinedTimestamp: NOW - 5 * DAY });
    let replied;

    assert.ok(testCommand.data.toJSON().options.find(o => o.name === 'goodbye').options.some(o => o.name === 'type'));

    await testCommand.execute({
        guild,
        member: invoker,
        memberPermissions: { has: () => true },
        options: { getSubcommand: () => 'goodbye', getString: () => 'kick' },
        reply: async payload => { replied = payload; }
    });

    assert.ok(replied.content.includes('Sent a test goodbye message'));
    assert.ok(cardOf(channel._sent[0]).text.includes('was kicked from'));
    assert.strictEqual(departures.departureCount('t1', 'admin1'), 0, 'a test is never recorded');
});

// No emoji

test('the cards use no emoji at all, even when Oscar\'s application emoji are loaded', async () => {
    let id = 9000;
    const cache = new Collection();

    await emojis.sync({
        application: {
            emojis: {
                cache,
                fetch: async () => new Collection(cache),
                create: async ({ name }) => {
                    const made = { id: String(++id), name, animated: false };
                    cache.set(made.id, made);
                    return made;
                },
                delete: async () => {}
            }
        }
    });

    const { guild, channel } = setupGoodbye('e1', { audit: { kick: [entry('u1', 'mod1', 'Reason here')] } });
    const w = setupWelcome('e2');

    departures.recordJoin('e1', 'u1', { source: 'invite', inviterId: 'inv1', code: 'abc' });

    await welcome.handleLeave(fakeMember(guild, 'u1', {
        nickname: 'Nick', joinedTimestamp: NOW - DAY, roles: [{ id: 'r1', position: 3 }]
    }), quick);
    await welcome.handleJoin(fakeMember(w.guild, 'u2'), { invite: { inviterId: 'inv1', invites: 2, code: 'abc', uses: 2 } });

    for (const payload of [channel._sent[0], w.channel._sent[0]]) {
        const { text } = cardOf(payload);

        assert.ok(!/<a?:\w+:\d+>/.test(text), 'no custom emoji');
        assert.ok(!/\p{Extended_Pictographic}/u.test(text), 'no unicode emoji');
        assert.ok(/^\*\*(Member|Departure)\*\* /m.test(text), 'details start with the bold label');
    }
});

test('there are no leftover greeting icon files', () => {
    const dir = path.join(__dirname, '..', 'assets', 'emojis');

    assert.strictEqual(fs.readdirSync(dir).filter(f => f.startsWith('oscar_g_')).length, 0);
});

(async () => {
    let failed = 0;

    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok  ${name}`);
        } catch (error) {
            failed++;
            console.error(`  FAIL  ${name}\n        ${error.stack.split('\n').slice(0, 3).join('\n        ')}`);
        }
    }

    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exitCode = failed ? 1 : 0;
})();
