'use strict';

// Standalone functional test suite for services/afk.js.
// Run with: node tests/afk.test.js
//
// Covers: set/get/remove AFK, guild isolation, message updates
// without duplicate rows, watcher insertion/duplicate-prevention/
// cleanup, nickname persistence (custom nickname, no nickname,
// duplicate-prefix prevention), multiple guilds for the same user,
// timestamp + restart-equivalent persistence (module cache reload
// against the same on-disk file), mention-notice deduplication, and
// external nickname-change synchronization while AFK. Never touches
// Discord - everything runs against fake guild/member/user objects
// and a throwaway sqlite file (see OSCAR_TEST_DB_PATH).

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-afk-test-')), 'test.sqlite');
process.env.OSCAR_TEST_DB_PATH = TEST_DB_PATH;

const afkService = require('../services/afk');
const db = require('../services/database');

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
    tests.push({ name, fn });
}

// Fakes

function fakeUser(id, { username = `user${id}`, globalName = null, bot = false } = {}) {
    const dms = [];
    return {
        id,
        username,
        globalName,
        bot,
        toString() { return `<@${id}>`; },
        send: async (payload) => { dms.push(payload); return payload; },
        _dms: dms
    };
}

function fakeMember(guild, user, { nickname = null, manageable = true } = {}) {
    return {
        id: user.id,
        guild,
        user,
        nickname,
        manageable,
        get displayName() { return this.nickname || user.globalName || user.username; },
        toString() { return `<@${user.id}>`; },
        async setNickname(value) {
            if (!this.manageable) {
                throw new Error('Missing Permissions');
            }
            this.nickname = value;
            return this;
        }
    };
}

function fakeGuild(id, { name = `Guild ${id}` } = {}) {
    const membersCache = new Map();
    const usersMap = new Map();

    return {
        id,
        name,
        members: {
            cache: membersCache,
            fetch: async (uid) => membersCache.get(uid) || null
        },
        client: {
            users: {
                fetch: async (uid) => usersMap.get(uid) || null
            }
        },
        _usersMap: usersMap
    };
}

function register(guild, member) {
    guild.members.cache.set(member.id, member);
    guild._usersMap.set(member.id, member.user);
}

function fakeMessage(guild, author, { mentionedUsers = [], content = 'hello' } = {}) {
    const sent = [];
    const mentions = new Map(mentionedUsers.map(u => [u.id, u]));

    return {
        guild,
        author,
        member: guild.members.cache.get(author.id) || null,
        content,
        mentions: { users: mentions },
        channel: {
            send: async (payload) => { sent.push(payload); return payload; }
        },
        _sent: sent
    };
}

// 1 & 2. set AFK / get AFK

test('setAfkStatus persists a new AFK record readable via db.getAfk', async () => {
    const guild = fakeGuild('g1');
    const user = fakeUser('u1', { globalName: 'James' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    await afkService.setAfkStatus(member, 'kal paper he ab nhi aaunga mai dc par :)');

    const record = db.getAfk('g1', 'u1');
    assert.ok(record, 'expected a persisted AFK record');
    assert.strictEqual(record.message, 'kal paper he ab nhi aaunga mai dc par :)');
});

// 3. guild isolation

test('AFK is scoped to guild_id + user_id, not global', async () => {
    const guildA = fakeGuild('gA');
    const guildB = fakeGuild('gB');
    const user = fakeUser('shared-user', { globalName: 'Shared' });

    const memberA = fakeMember(guildA, user, { nickname: null });
    register(guildA, memberA);

    await afkService.setAfkStatus(memberA, 'AFK in A only');

    assert.ok(db.getAfk('gA', 'shared-user'), 'should be AFK in guild A');
    assert.strictEqual(db.getAfk('gB', 'shared-user'), null, 'should NOT be AFK in guild B');
});

// 4. remove AFK

test('clearAfk removes the persisted record', async () => {
    const guild = fakeGuild('g4');
    const user = fakeUser('u4', { globalName: 'Four' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    await afkService.setAfkStatus(member, 'brb');
    const result = await afkService.clearAfk(guild, 'u4', { member });

    assert.ok(result, 'clearAfk should return the removed record');
    assert.strictEqual(db.getAfk('g4', 'u4'), null);
});

test('clearAfk on a user who is not AFK returns null (idempotent)', async () => {
    const guild = fakeGuild('g4b');
    const result = await afkService.clearAfk(guild, 'nobody', {});
    assert.strictEqual(result, null);
});

// 5. update AFK message (no duplicate state)

test('setAfkStatus called again while already AFK updates the message instead of duplicating', async () => {
    const guild = fakeGuild('g5');
    const user = fakeUser('u5', { globalName: 'Five' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    const first = await afkService.setAfkStatus(member, 'first message');
    assert.strictEqual(first.alreadyAfk, false);

    const second = await afkService.setAfkStatus(member, 'updated message');
    assert.strictEqual(second.alreadyAfk, true);
    assert.strictEqual(second.record.message, 'updated message');
    assert.strictEqual(second.record.started_at, first.record.started_at, 'started_at should not reset on a message update');
});

// 6 & 7. watcher insertion + duplicate prevention

test('watcher subscription is stored and duplicate clicks do not create a second row', () => {
    db.addWatcher('g6', 'afk-user', 'watcher-1');
    db.addWatcher('g6', 'afk-user', 'watcher-1'); // duplicate click

    const watchers = db.getWatchers('g6', 'afk-user');
    assert.strictEqual(watchers.length, 1);
    assert.strictEqual(db.isWatching('g6', 'afk-user', 'watcher-1'), true);
});

// 8. watcher cleanup on AFK end

test('clearAfk clears watcher subscriptions for that AFK session', async () => {
    const guild = fakeGuild('g8');
    const user = fakeUser('u8', { globalName: 'Eight' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    const watcher = fakeUser('watcher8');
    register(guild, fakeMember(guild, watcher, { nickname: null }));

    await afkService.setAfkStatus(member, 'brb');
    db.addWatcher('g8', 'u8', 'watcher8');

    await afkService.clearAfk(guild, 'u8', { member });

    assert.strictEqual(db.getWatchers('g8', 'u8').length, 0);
    assert.strictEqual(watcher._dms.length, 1, 'watcher should have been DM-notified before cleanup');
});

// 9, 10 & 11. Nickname persistence: custom nickname vs no nickname

test('AFK with an existing custom nickname prefixes and restores it exactly', async () => {
    const guild = fakeGuild('g10');
    const user = fakeUser('u10', { username: 'james.cf' });
    const member = fakeMember(guild, user, { nickname: 'Cool James' });
    register(guild, member);

    await afkService.setAfkStatus(member, 'afk');
    assert.strictEqual(member.nickname, '[AFK] Cool James');

    const record = db.getAfk('g10', 'u10');
    assert.strictEqual(record.base_nickname, 'Cool James');
    assert.strictEqual(record.had_nickname, 1);

    await afkService.clearAfk(guild, 'u10', { member });
    assert.strictEqual(member.nickname, 'Cool James', 'nickname should be restored exactly, not the username');
});

test('AFK with no server nickname uses the global display name, never the username, and restores to null', async () => {
    const guild = fakeGuild('g11');
    const user = fakeUser('u11', { username: 'james.cf', globalName: 'James' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    await afkService.setAfkStatus(member, 'afk');
    assert.strictEqual(member.nickname, '[AFK] James');
    assert.notStrictEqual(member.nickname, '[AFK] james.cf');

    const record = db.getAfk('g11', 'u11');
    assert.strictEqual(record.had_nickname, 0);

    await afkService.clearAfk(guild, 'u11', { member });
    assert.strictEqual(member.nickname, null, 'nickname should be restored to null, not the username');
});

// 12. duplicate [AFK] prefix prevention

test('calling /afk set repeatedly never produces a doubled [AFK] [AFK] prefix', async () => {
    const guild = fakeGuild('g12');
    const user = fakeUser('u12', { globalName: 'Twelve' });
    const member = fakeMember(guild, user, { nickname: null });
    register(guild, member);

    await afkService.setAfkStatus(member, 'first');
    assert.strictEqual(member.nickname, '[AFK] Twelve');

    await afkService.setAfkStatus(member, 'second');
    assert.strictEqual(member.nickname, '[AFK] Twelve', 'nickname must not change on a message-only update');
});

// 13. multiple guilds for the same user

test('the same user can be AFK in multiple guilds independently, each with its own nickname state', async () => {
    const guildA = fakeGuild('g13a');
    const guildB = fakeGuild('g13b');
    const user = fakeUser('u13', { globalName: 'Thirteen' });

    const memberA = fakeMember(guildA, user, { nickname: 'NickInA' });
    const memberB = fakeMember(guildB, user, { nickname: null });
    register(guildA, memberA);
    register(guildB, memberB);

    await afkService.setAfkStatus(memberA, 'afk in A');
    await afkService.setAfkStatus(memberB, 'afk in B');

    assert.strictEqual(memberA.nickname, '[AFK] NickInA');
    assert.strictEqual(memberB.nickname, '[AFK] Thirteen');

    await afkService.clearAfk(guildA, 'u13', { member: memberA });

    assert.strictEqual(db.getAfk('g13a', 'u13'), null, 'removed in guild A');
    assert.ok(db.getAfk('g13b', 'u13'), 'still AFK in guild B');
    assert.strictEqual(memberB.nickname, '[AFK] Thirteen', 'guild B nickname untouched by guild A removal');
});

// 14 & 15. timestamp + restart-equivalent persistence

test('AFK state (including timestamps) survives a simulated restart (module cache reload against the same db file)', async () => {
    const guild = fakeGuild('g14');
    const user = fakeUser('u14', { globalName: 'Fourteen' });
    const member = fakeMember(guild, user, { nickname: 'Original' });
    register(guild, member);

    const before = await afkService.setAfkStatus(member, 'surviving restart');

    // Simulate a restart: drop every cached module and require the
    // database (and afk service) fresh, pointed at the exact same
    // on-disk sqlite file. If SQLite were not the real source of
    // truth (e.g. an in-memory Map), this would come back empty.
    for (const key of Object.keys(require.cache)) {
        if (key.includes(`${path.sep}services${path.sep}database.js`) || key.includes(`${path.sep}services${path.sep}afk.js`) || key.includes(`${path.sep}services${path.sep}config.js`)) {
            delete require.cache[key];
        }
    }

    const reloadedDb = require('../services/database');
    const after = reloadedDb.getAfk('g14', 'u14');

    assert.ok(after, 'AFK record should still exist after reload');
    assert.strictEqual(after.message, 'surviving restart');
    assert.strictEqual(after.started_at, before.record.started_at);
    assert.strictEqual(after.base_nickname, 'Original');
});

// Mention notice deduplication

test('mentioning the same AFK user does not produce duplicate notices, and non-AFK/self/bot mentions are ignored', async () => {
    // Re-require afk fresh (see restart test above) so this uses the
    // live, non-cache-cleared database connection consistently.
    delete require.cache[require.resolve('../services/afk')];
    delete require.cache[require.resolve('../services/database')];
    const afk = require('../services/afk');
    const database = require('../services/database');

    const guild = fakeGuild('g-mention');
    const afkUser = fakeUser('afk-target', { globalName: 'Target' });
    const afkMember = fakeMember(guild, afkUser, { nickname: null });
    register(guild, afkMember);

    const botUser = fakeUser('bot-user', { bot: true });
    register(guild, fakeMember(guild, botUser));

    const author = fakeUser('author');
    register(guild, fakeMember(guild, author));

    await afk.setAfkStatus(afkMember, 'busy');

    const message = fakeMessage(guild, author, {
        mentionedUsers: [afkUser, botUser, author]
    });

    await afk.handleMessage(message);

    assert.strictEqual(message._sent.length, 1, 'exactly one mention-notice message should be sent');
    assert.strictEqual(message._sent[0].embeds.length, 1, 'only the genuinely-AFK, non-bot, non-self mention should produce an embed');

    database.removeAfk('g-mention', 'afk-target');
});

// Nickname sync while AFK (external staff /nick change)

test('handleNicknameSync adopts a genuine external nickname change and keeps the [AFK] prefix, without looping', async () => {
    delete require.cache[require.resolve('../services/afk')];
    const afk = require('../services/afk');

    const guild = fakeGuild('g-sync');
    const user = fakeUser('u-sync', { globalName: 'Sync' });
    const member = fakeMember(guild, user, { nickname: 'James' });
    register(guild, member);

    await afk.setAfkStatus(member, 'afk');
    assert.strictEqual(member.nickname, '[AFK] James');

    // Staff renames the member directly (bypassing this service) -
    // simulate the resulting guildMemberUpdate.
    const oldMember = { nickname: member.nickname };
    member.nickname = 'James123';

    await afk.handleNicknameSync(oldMember, member);

    assert.strictEqual(member.nickname, '[AFK] James123', 'prefix should follow the new external nickname');

    await afk.clearAfk(guild, 'u-sync', { member });
    assert.strictEqual(member.nickname, 'James123', 'should restore to the newer nickname, not the pre-AFK one');
});

// Member leaving cleans AFK state and watcher subscriptions

test('handleMemberLeave cleans up the leaver\'s own AFK record and any watcher subscriptions they held', () => {
    const guild = fakeGuild('g-leave');

    db.setAfk('g-leave', 'leaver', {
        message: 'afk',
        startedAt: Date.now(),
        baseNickname: 'Leaver',
        hadNickname: false
    });
    db.addWatcher('g-leave', 'someone-else', 'leaver');

    afkService.handleMemberLeave({ id: 'leaver', guild });

    assert.strictEqual(db.getAfk('g-leave', 'leaver'), null);
    assert.strictEqual(db.isWatching('g-leave', 'someone-else', 'leaver'), false);
});

// Runner

(async () => {
    for (const { name, fn } of tests) {
        try {
            await fn();
            passed++;
            console.log(`  ok - ${name}`);
        } catch (err) {
            failed++;
            console.log(`  FAIL - ${name}`);
            console.log(`         ${err.message}`);
        }
    }

    console.log(`\n${passed}/${passed + failed} assertions passed.`);
    process.exitCode = failed ? 1 : 0;
})();
