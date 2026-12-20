'use strict';

// Standalone functional tests for services/inviteTracker.js.
// Run with: node tests/inviteTracker.test.js
//
// Covers: attributing a join to the invite whose use count went up,
// running invite totals, single-use invites that Discord deletes,
// vanity links, ambiguity (never guess), failures (never throw),
// rejoins, two people joining at the same moment, and who added a bot.
// Uses a throwaway sqlite file (see OSCAR_TEST_DB_PATH).

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.OSCAR_TEST_DB_PATH = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-invite-test-')),
    'test.sqlite'
);

const tracker = require('../services/inviteTracker');
const db = require('../services/database');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const tick = () => new Promise(resolve => setImmediate(resolve));

// A guild whose invites are whatever `state.invites` currently says.
function fakeGuild(id, state) {
    return {
        id,
        name: `Guild ${id}`,
        vanityURLCode: state.vanity ? 'cool' : null,
        fetchVanityData: async () => ({ code: 'cool', uses: state.vanity?.uses ?? 0 }),
        invites: {
            fetch: async () => {
                await tick();

                if (state.fail) {
                    throw new Error('Missing Permissions');
                }

                const list = (state.script ? state.script.shift() : state.invites)
                    .map(i => ({ maxUses: 0, ...i }));

                return { values: () => list[Symbol.iterator]() };
            }
        }
    };
}

function member(guild, id) {
    return { id, guild };
}

const inv = (code, uses, inviterId, extra = {}) => ({ code, uses, inviterId, ...extra });

async function fresh(guildId, invites, extra = {}) {
    tracker._reset();
    const state = { invites, ...extra };
    const guild = fakeGuild(guildId, state);
    await tracker.cacheGuild(guild);
    return { state, guild };
}

test('credits the invite whose use count went up', async () => {
    const { state, guild } = await fresh('g1', [inv('aaa', 0, 'X'), inv('bbb', 3, 'Y')]);

    state.invites = [inv('aaa', 1, 'X'), inv('bbb', 3, 'Y')];

    const result = await tracker.trackJoin(member(guild, 'new1'));

    assert.strictEqual(result.inviterId, 'X');
    assert.strictEqual(result.code, 'aaa');
    assert.strictEqual(result.invites, 1);
});

test('the count grows with every member the same person brings in', async () => {
    const { state, guild } = await fresh('g2', [inv('aaa', 0, 'X')]);

    state.invites = [inv('aaa', 1, 'X')];
    assert.strictEqual((await tracker.trackJoin(member(guild, 'a'))).invites, 1);

    state.invites = [inv('aaa', 2, 'X')];
    assert.strictEqual((await tracker.trackJoin(member(guild, 'b'))).invites, 2);

    state.invites = [inv('aaa', 3, 'X')];
    assert.strictEqual((await tracker.trackJoin(member(guild, 'c'))).invites, 3);
});

test('uses from before tracking started still count toward the total', async () => {
    const { state, guild } = await fresh('g3', [inv('aaa', 9, 'X')]);

    state.invites = [inv('aaa', 10, 'X')];

    assert.strictEqual((await tracker.trackJoin(member(guild, 'a'))).invites, 10);
});

test('a total spans all of that person\'s invites', async () => {
    const { state, guild } = await fresh('g4', [inv('aaa', 2, 'X'), inv('bbb', 1, 'X')]);

    state.invites = [inv('aaa', 2, 'X'), inv('bbb', 2, 'X')];

    assert.strictEqual((await tracker.trackJoin(member(guild, 'a'))).invites, 4);
});

test('a brand-new invite that was used straight away is credited', async () => {
    const { state, guild } = await fresh('g5', [inv('aaa', 0, 'X')]);

    state.invites = [inv('aaa', 0, 'X'), inv('new', 1, 'Z')];

    const result = await tracker.trackJoin(member(guild, 'a'));

    assert.strictEqual(result.inviterId, 'Z');
});

test('a single-use invite that Discord deleted is credited', async () => {
    const { state, guild } = await fresh('g6', [inv('one', 0, 'X', { maxUses: 1 }), inv('bbb', 5, 'Y')]);

    state.invites = [inv('bbb', 5, 'Y')];

    const result = await tracker.trackJoin(member(guild, 'a'));

    assert.strictEqual(result.inviterId, 'X');
});

test('a single-use invite is still credited when its delete event arrives first', async () => {
    const { state, guild } = await fresh('g7', [inv('one', 0, 'X', { maxUses: 1 })]);

    tracker.onInviteDelete({ code: 'one', guild: { id: 'g7' } });
    state.invites = [];

    const result = await tracker.trackJoin(member(guild, 'a'));

    assert.strictEqual(result.inviterId, 'X');
});

test('an unlimited invite that was merely deleted is not credited to anyone', async () => {
    const { state, guild } = await fresh('g8', [inv('aaa', 4, 'X')]);

    tracker.onInviteDelete({ code: 'aaa', guild: { id: 'g8' } });
    state.invites = [];

    assert.strictEqual(await tracker.trackJoin(member(guild, 'a')), null);
});

test('nothing changed: the inviter is unknown (null), not guessed', async () => {
    const { guild } = await fresh('g9', [inv('aaa', 1, 'X')]);

    assert.strictEqual(await tracker.trackJoin(member(guild, 'a')), null);
});

test('two invites going up at once is ambiguous, so nobody is credited', async () => {
    const { state, guild } = await fresh('g10', [inv('aaa', 0, 'X'), inv('bbb', 0, 'Y')]);

    state.invites = [inv('aaa', 1, 'X'), inv('bbb', 1, 'Y')];

    assert.strictEqual(await tracker.trackJoin(member(guild, 'a')), null);
});

test('an invite with no known creator is not credited', async () => {
    const { state, guild } = await fresh('g11', [inv('aaa', 0, null)]);

    state.invites = [inv('aaa', 1, null)];

    assert.strictEqual(await tracker.trackJoin(member(guild, 'a')), null);
});

test('vanity link joins are reported as vanity', async () => {
    const { state, guild } = await fresh('g12', [], { vanity: { uses: 10 } });

    state.vanity = { uses: 11 };

    const result = await tracker.trackJoin(member(guild, 'a'));

    assert.strictEqual(result.vanity, true);
    assert.strictEqual(result.inviterId, null);
});

test('missing permission resolves to null and never throws', async () => {
    const { state, guild } = await fresh('g13', [inv('aaa', 0, 'X')]);

    state.fail = true;

    assert.strictEqual(await tracker.trackJoin(member(guild, 'a')), null);
});

test('rejoining does not count twice', async () => {
    const { state, guild } = await fresh('g14', [inv('aaa', 0, 'X')]);

    state.invites = [inv('aaa', 1, 'X')];
    await tracker.trackJoin(member(guild, 'same'));

    state.invites = [inv('aaa', 2, 'X')];
    await tracker.trackJoin(member(guild, 'same'));

    assert.strictEqual(db.inviteCount('g14', 'X'), 1);
});

test('inviteCreate adds to the cache so the first use of a new invite is seen', async () => {
    const { state, guild } = await fresh('g15', []);

    tracker.onInviteCreate({ code: 'fresh', uses: 0, maxUses: 0, inviterId: 'Q', guild: { id: 'g15' } });
    state.invites = [inv('fresh', 1, 'Q')];

    assert.strictEqual((await tracker.trackJoin(member(guild, 'a'))).inviterId, 'Q');
});

test('two people joining at the same moment are each credited correctly', async () => {
    tracker._reset();

    const state = {};
    const guild = fakeGuild('g16', state);

    // Starting point, before either join.
    state.invites = [inv('aaa', 0, 'X'), inv('bbb', 0, 'Y')];
    await tracker.cacheGuild(guild);

    // Scripted snapshots: what Discord reports for the 1st and 2nd join.
    state.script = [
        [inv('aaa', 1, 'X'), inv('bbb', 0, 'Y')],
        [inv('aaa', 1, 'X'), inv('bbb', 1, 'Y')]
    ];

    const [first, second] = await Promise.all([
        tracker.trackJoin(member(guild, 'p1')),
        tracker.trackJoin(member(guild, 'p2'))
    ]);

    assert.strictEqual(first.inviterId, 'X');
    assert.strictEqual(second.inviterId, 'Y');
});

// Who added a bot

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

function botGuild({ canViewAudit = true, entries = [], fail = false } = {}) {
    const calls = { n: 0, types: [] };

    return {
        calls,
        id: 'bg',
        name: 'Bot Guild',
        members: { me: { permissions: { has: p => canViewAudit && p === PermissionFlagsBits.ViewAuditLog } } },
        fetchAuditLogs: async ({ type }) => {
            calls.n++;
            calls.types.push(type);

            if (fail) throw new Error('Missing Access');

            const list = typeof entries === 'function' ? entries(calls.n) : entries;
            return { entries: new Map(list.map((e, i) => [String(i), e])) };
        }
    };
}

const fast = { retryMs: 1, attempts: 4 };
const entry = (targetId, executorId, ageMs = 500) => ({ targetId, executorId, createdTimestamp: Date.now() - ageMs });

test('finds who added a bot from the audit log', async () => {
    const guild = botGuild({ entries: [entry('other', 'Z'), entry('bot1', 'ADMIN')] });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), 'ADMIN');
    assert.deepStrictEqual(guild.calls.types, [AuditLogEvent.BotAdd]);
});

test('ignores an old audit entry for the same bot id', async () => {
    const guild = botGuild({ entries: [entry('bot1', 'ADMIN', 10 * 60 * 1000)] });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), null);
});

test('waits for a late audit log entry', async () => {
    const guild = botGuild({ entries: n => (n < 3 ? [] : [entry('bot1', 'ADMIN')]) });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), 'ADMIN');
    assert.strictEqual(guild.calls.n, 3);
});

test('gives up with null when no entry ever appears', async () => {
    const guild = botGuild({ entries: [] });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), null);
    assert.strictEqual(guild.calls.n, 4);
});

test('without View Audit Log it returns null and does not call Discord', async () => {
    const guild = botGuild({ canViewAudit: false });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), null);
    assert.strictEqual(guild.calls.n, 0);
});

test('an audit log error resolves to null and never throws', async () => {
    const guild = botGuild({ fail: true });

    assert.strictEqual(await tracker.findBotAdder(member(guild, 'bot1'), fast), null);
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
