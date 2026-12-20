'use strict';

// Standalone functional test suite for services/messageActivity.js
// Run with: node tests/messageActivity.test.js

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

// Isolate this run's database from the real production database - see
// the OSCAR_TEST_DB_PATH check in services/database.js. Without this,
// every test guild (test-guild-1, test-guild-lb-1, ...) below gets
// written into the real production database instead of a throwaway one.
const TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-msgactivity-test-')), 'test.sqlite');
process.env.OSCAR_TEST_DB_PATH = TEST_DB_PATH;

const messageActivity = require('../services/messageActivity');
const { db } = require('../services/database');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok - ${name}`);
    } catch (err) {
        failed++;
        failures.push({ name, err });
        console.log(`  FAIL - ${name}`);
        console.log(`         ${err.message}`);
    }
}

// Isolate every test run from real data left behind by previous runs.
function wipeGuild(guildId) {
    db.prepare('DELETE FROM message_activity_daily WHERE guild_id = ?').run(guildId);
    db.prepare('DELETE FROM message_activity_totals WHERE guild_id = ?').run(guildId);
}

const DAY_MS = 86_400_000;

// Fixed anchor timestamp (a known UTC noon) so tests are deterministic
// regardless of when they run.
const ANCHOR = Date.UTC(2026, 0, 15, 12, 0, 0); // Thursday 2026-01-15

// 1. date key helpers

test('1. dateKey formats as YYYY-MM-DD in UTC', () => {
    assert.strictEqual(messageActivity.dateKey(ANCHOR, 'UTC'), '2026-01-15');
});

test('2. addDaysToDateKey moves forward and backward correctly', () => {
    assert.strictEqual(messageActivity.addDaysToDateKey('2026-01-15', 1), '2026-01-16');
    assert.strictEqual(messageActivity.addDaysToDateKey('2026-01-15', -1), '2026-01-14');
    // Month boundary
    assert.strictEqual(messageActivity.addDaysToDateKey('2026-01-31', 1), '2026-02-01');
});

test('3. weekStartDateKey resolves to the Monday of that week', () => {
    // 2026-01-15 is a Thursday; Monday of that week is 2026-01-12.
    assert.strictEqual(messageActivity.weekStartDateKey('2026-01-15'), '2026-01-12');
});

test('4. monthStartDateKey resolves to the 1st of the month', () => {
    assert.strictEqual(messageActivity.monthStartDateKey('2026-01-15'), '2026-01-01');
});

// 2. message counting

test('5. same-day messages increment the same daily record', () => {
    const g = 'test-guild-1';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'userA', ANCHOR);
    messageActivity.trackMessage(g, 'userA', ANCHOR + 1000);
    messageActivity.trackMessage(g, 'userA', ANCHOR + 2000);

    const stats = messageActivity.getUserStats(g, 'userA', ANCHOR);
    assert.strictEqual(stats.today, 3);
    assert.strictEqual(stats.allTime, 3);
});

test('6. a new day creates a separate daily record without resetting all-time', () => {
    const g = 'test-guild-2';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'userA', ANCHOR);
    messageActivity.trackMessage(g, 'userA', ANCHOR + DAY_MS);

    const statsDay2 = messageActivity.getUserStats(g, 'userA', ANCHOR + DAY_MS);
    assert.strictEqual(statsDay2.today, 1);
    assert.strictEqual(statsDay2.allTime, 2);
});

test('7. weekly and monthly totals sum across daily records', () => {
    const g = 'test-guild-3';
    wipeGuild(g);

    // ANCHOR (2026-01-15) is a Thursday; +3 days lands on Sunday
    // 2026-01-18, the last day of that same Mon-Sun week.
    for (let i = 0; i < 4; i++) {
        messageActivity.trackMessage(g, 'userA', ANCHOR + i * DAY_MS);
    }

    const stats = messageActivity.getUserStats(g, 'userA', ANCHOR + 3 * DAY_MS);
    assert.strictEqual(stats.week, 4); // all 4 days fall in the same Mon-Sun week
    assert.strictEqual(stats.month, 4); // all 4 days fall in January
    assert.strictEqual(stats.allTime, 4);
});

test('8. streak increments on consecutive days and resets after a gap', () => {
    const g = 'test-guild-4';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'userA', ANCHOR);
    messageActivity.trackMessage(g, 'userA', ANCHOR + DAY_MS);
    messageActivity.trackMessage(g, 'userA', ANCHOR + 2 * DAY_MS);

    let stats = messageActivity.getUserStats(g, 'userA', ANCHOR + 2 * DAY_MS);
    assert.strictEqual(stats.currentStreak, 3);
    assert.strictEqual(stats.bestStreak, 3);

    // Skip a day - streak should reset to 1, best streak preserved.
    messageActivity.trackMessage(g, 'userA', ANCHOR + 4 * DAY_MS);

    stats = messageActivity.getUserStats(g, 'userA', ANCHOR + 4 * DAY_MS);
    assert.strictEqual(stats.currentStreak, 1);
    assert.strictEqual(stats.bestStreak, 3);
});

test('9. multiple messages in one day do not double-count the streak', () => {
    const g = 'test-guild-5';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'userA', ANCHOR);
    messageActivity.trackMessage(g, 'userA', ANCHOR + 1000);
    messageActivity.trackMessage(g, 'userA', ANCHOR + 2000);

    const stats = messageActivity.getUserStats(g, 'userA', ANCHOR);
    assert.strictEqual(stats.currentStreak, 1);
});

// 3. guild isolation

test('10. the same user in two guilds has independent statistics', () => {
    const gA = 'test-guild-iso-a';
    const gB = 'test-guild-iso-b';
    wipeGuild(gA);
    wipeGuild(gB);

    messageActivity.trackMessage(gA, 'sharedUser', ANCHOR);
    messageActivity.trackMessage(gA, 'sharedUser', ANCHOR + 1000);
    messageActivity.trackMessage(gB, 'sharedUser', ANCHOR);

    const statsA = messageActivity.getUserStats(gA, 'sharedUser', ANCHOR);
    const statsB = messageActivity.getUserStats(gB, 'sharedUser', ANCHOR);

    assert.strictEqual(statsA.allTime, 2);
    assert.strictEqual(statsB.allTime, 1);
});

// 4. leaderboard sorting, rank, ties

test('11. leaderboard sorts descending by all-time messages', () => {
    const g = 'test-guild-lb-1';
    wipeGuild(g);

    for (let i = 0; i < 3; i++) messageActivity.trackMessage(g, 'low', ANCHOR + i * 1000);
    for (let i = 0; i < 10; i++) messageActivity.trackMessage(g, 'high', ANCHOR + i * 1000);
    for (let i = 0; i < 6; i++) messageActivity.trackMessage(g, 'mid', ANCHOR + i * 1000);

    const { rows } = messageActivity.getAllTimeLeaderboardPage(g, 1);
    assert.deepStrictEqual(rows.map(r => r.user_id), ['high', 'mid', 'low']);
    assert.strictEqual(rows[0].count, 10);
});

test('12. rank is calculated correctly relative to other members', () => {
    const g = 'test-guild-lb-2';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'a', ANCHOR); // will get to 10000
    for (let i = 0; i < 3; i++) messageActivity.trackMessage(g, 'd', ANCHOR + i * 1000);

    // Simulate larger counts directly for speed instead of looping thousands of times.
    db.prepare(
        'INSERT INTO message_activity_totals (guild_id, user_id, total_messages, current_streak, best_streak, last_active_date, last_message_at) VALUES (?,?,?,?,?,?,?)'
    ).run(g, 'top1', 10000, 1, 1, '2026-01-01', Date.now());

    db.prepare(
        'INSERT INTO message_activity_totals (guild_id, user_id, total_messages, current_streak, best_streak, last_active_date, last_message_at) VALUES (?,?,?,?,?,?,?)'
    ).run(g, 'top2', 9000, 1, 1, '2026-01-01', Date.now());

    db.prepare(
        'INSERT INTO message_activity_totals (guild_id, user_id, total_messages, current_streak, best_streak, last_active_date, last_message_at) VALUES (?,?,?,?,?,?,?)'
    ).run(g, 'top3', 7000, 1, 1, '2026-01-01', Date.now());

    // 'd' has 3 messages, ranking after top1 (10000), top2 (9000), top3 (7000), a (1) => rank 4
    // (top1, top2, top3, then d with 3 beats a with 1)
    const rankD = messageActivity.getAllTimeRank(g, 'd');
    assert.strictEqual(rankD, 4);
});

test('13. ties are broken deterministically by ascending user ID', () => {
    const g = 'test-guild-lb-3';
    wipeGuild(g);

    for (let i = 0; i < 5; i++) messageActivity.trackMessage(g, 'userB', ANCHOR + i * 1000);
    for (let i = 0; i < 5; i++) messageActivity.trackMessage(g, 'userA', ANCHOR + i * 1000);

    const { rows } = messageActivity.getAllTimeLeaderboardPage(g, 1);
    // Both have 5 messages - 'userA' sorts before 'userB' alphabetically.
    assert.strictEqual(rows[0].user_id, 'userA');
    assert.strictEqual(rows[1].user_id, 'userB');
});

test('14. an empty leaderboard returns no rows without throwing', () => {
    const g = 'test-guild-lb-empty';
    wipeGuild(g);

    const { rows, totalCount } = messageActivity.getAllTimeLeaderboardPage(g, 1);
    assert.strictEqual(rows.length, 0);
    assert.strictEqual(totalCount, 0);
});

test('15. a user who never sent a message is Unranked', () => {
    const g = 'test-guild-unranked';
    wipeGuild(g);

    messageActivity.trackMessage(g, 'active', ANCHOR);

    const rank = messageActivity.getAllTimeRank(g, 'ghost-user');
    assert.strictEqual(rank, null);
});

// 5. staff goal status

test('16. goal status brackets match the documented thresholds', () => {
    assert.strictEqual(messageActivity.getGoalStatus(0, 300).label, 'Very Low');
    assert.strictEqual(messageActivity.getGoalStatus(70, 300).label, 'Very Low'); // 23.3%
    assert.strictEqual(messageActivity.getGoalStatus(100, 300).label, 'Low'); // 33.3%
    assert.strictEqual(messageActivity.getGoalStatus(200, 300).label, 'Progressing'); // 66.6%
    assert.strictEqual(messageActivity.getGoalStatus(250, 300).label, 'Almost There'); // 83.3%
    assert.strictEqual(messageActivity.getGoalStatus(300, 300).label, 'Completed');
    assert.strictEqual(messageActivity.getGoalStatus(300, 300).completed, true);
});

test('17. exceeding the goal is not capped and is marked completed', () => {
    const status = messageActivity.getGoalStatus(417, 300);
    assert.strictEqual(status.completed, true);
    assert.ok(status.percent > 100);
    // Percent itself is not capped, only the display bracket lookup is.
    assert.ok(Math.abs(status.percent - 139) < 0.1);
});

test('18. a goal of zero is treated as an invalid config safely (no crash / divide-by-zero)', () => {
    const status = messageActivity.getGoalStatus(50, 0);
    assert.ok(Number.isFinite(status.percent));
});

// 6. staff activity role resolution

test('19. default staff activity roles contain no duplicate IDs', () => {
    const ids = messageActivity.getStaffRoleIds(null);
    assert.strictEqual(new Set(ids).size, ids.length);
});

test('20. guild-configured staff roles are included', () => {
    const ids = messageActivity.getStaffRoleIds({
        staff_activity_role_ids: '111, 222,'
    });

    assert.ok(ids.includes('111'));
    assert.ok(ids.includes('222'));
    assert.strictEqual(new Set(ids).size, ids.length);
});

test('21. staff activity report counts configured staff members and excludes bots', () => {
    const guildId = 'test-guild-staff-report';
    const staffUser = { id: 'staff-user', user: { bot: false } };
    const quietStaff = { id: 'quiet-staff', user: { bot: false } };
    const botMember = { id: 'staff-bot', user: { bot: true } };

    const role = {
        members: new Map([
            [staffUser.id, staffUser],
            [quietStaff.id, quietStaff],
            [botMember.id, botMember]
        ])
    };

    const guild = {
        id: guildId,
        roles: {
            cache: new Map([['staff-role', role]])
        }
    };

    wipeGuild(guildId);

    messageActivity.trackMessage(guildId, staffUser.id, ANCHOR);
    messageActivity.trackMessage(guildId, staffUser.id, ANCHOR + 1000);

    const day = messageActivity.dateKey(ANCHOR);
    const report = messageActivity.getStaffActivityReport(
        guild,
        {
            staff_activity_role_ids: 'staff-role',
            daily_message_goal: 2
        },
        day
    );

    assert.strictEqual(report.total, 2);
    assert.strictEqual(report.completed, 1);
    assert.strictEqual(report.members[0].userId, staffUser.id);
    assert.strictEqual(report.members[0].count, 2);
    assert.strictEqual(report.members[0].completed, true);
    assert.strictEqual(report.members[1].userId, quietStaff.id);
    assert.strictEqual(report.members[1].count, 0);
    assert.ok(!report.members.some(member => member.userId === botMember.id));
});

test('22. repeated configured roles are deduplicated', () => {
    const ids = messageActivity.getStaffRoleIds({
        staff_activity_role_ids: '111, 222, 111'
    });

    assert.strictEqual(ids.filter(id => id === '111').length, 1);
});
// Summary

console.log(`\n${passed} passed, ${failed} failed`);

if (failed) {
    console.log('\nFailures:');
    for (const { name, err } of failures) {
        console.log(`  - ${name}: ${err.message}`);
    }
}

process.exitCode = failed ? 1 : 0;

// Clean up the isolated test database file/directory.
try {
    fs.rmSync(path.dirname(TEST_DB_PATH), { recursive: true, force: true });
} catch {
    // best-effort cleanup only
}
