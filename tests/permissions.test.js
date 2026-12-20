'use strict';

// Standalone functional test suite for the centralized hierarchy
// layer added to utils/permissions.js (canManageRole, canManageMember,
// their bot-side counterparts, canAssignRoleToMember, and the
// assertCanManageRole / assertCanModerateMember wrappers).
//
// Run with: node tests/permissions.test.js
//
// Deliberately exercises the exact scenarios called out in the
// project's security spec (Moderator/Administrator/Staff example
// chain, self-escalation, server owner protection, bot hierarchy,
// equal-position denial). Never touches Discord, the database, or
// config/permission.js's real role IDs - the tier check
// (canModerate/canUseStaff) is satisfied in these tests via a fake
// `permissions.has(Administrator)` flag rather than real staff role
// IDs, so this file has zero dependency on config data.

const assert = require('assert');

const {
    canManageRole,
    canBotManageRole,
    canManageMember,
    canBotManageMember,
    canAssignRoleToMember,
    assertCanManageRole,
    assertCanModerateMember,
    highestPosition
} = require('../utils/permissions');

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
    tests.push({ name, fn });
}

// Fakes
//
// Position numbering follows the example hierarchy from the spec:
//   Oscar Bot(4) > Staff(3) > Administrator(2) > Moderator(1) > @everyone(0)

function fakeGuild(id = 'guild1', ownerId = 'owner1') {
    const guild = {
        id,
        ownerId,
        members: { me: null },
        roles: { cache: new Map() }
    };
    return guild;
}

function fakeRole(guild, id, position, { managed = false } = {}) {
    return { id, guild, position, managed };
}

function fakeMember(guild, id, position, { isAdmin = false, isModerateMembers = false } = {}) {
    const cache = new Map();
    // hasStaffRole() in utils/permissions.js calls m.roles.cache.some(...) -
    // real discord.js Collections extend Map with array methods; a plain
    // Map doesn't have .some(), so shim just that one method.
    cache.some = (fn) => { for (const v of cache.values()) { if (fn(v)) return true; } return false; };

    return {
        id,
        guild,
        roles: { cache, highest: { position } },
        permissions: {
            has: (flag) => {
                if (isAdmin) return true; // simulate PermissionFlagsBits.Administrator
                if (isModerateMembers) return true;
                return false;
            }
        }
    };
}

// A fixed little world matching the spec's example chain.
function makeWorld() {
    const guild = fakeGuild();

    const everyoneRole = fakeRole(guild, guild.id, 0); // @everyone shares the guild id
    const moderatorRole = fakeRole(guild, 'role-mod', 1);
    const adminRole = fakeRole(guild, 'role-admin', 2);
    const staffRole = fakeRole(guild, 'role-staff', 3);
    const managedRole = fakeRole(guild, 'role-managed', 2, { managed: true });

    guild.roles.cache.set(everyoneRole.id, everyoneRole);
    guild.roles.cache.set(moderatorRole.id, moderatorRole);
    guild.roles.cache.set(adminRole.id, adminRole);
    guild.roles.cache.set(staffRole.id, staffRole);
    guild.roles.cache.set(managedRole.id, managedRole);

    // Bot sits above everything by default.
    guild.members.me = { id: 'bot1', roles: { highest: { position: 4 } } };

    const moderatorMember = fakeMember(guild, 'u-mod', 1, { isModerateMembers: true });
    const adminMember = fakeMember(guild, 'u-admin', 2, { isAdmin: true }); // Discord Administrator perm
    const staffMember = fakeMember(guild, 'u-staff', 3, { isModerateMembers: true });
    const ownerMember = fakeMember(guild, guild.ownerId, 1); // deliberately low role position

    return { guild, everyoneRole, moderatorRole, adminRole, staffRole, managedRole, moderatorMember, adminMember, staffMember, ownerMember };
}

// Canmanagerole - actor vs role, pure hierarchy

test('canManageRole: strictly higher role is allowed', () => {
    const { adminMember, moderatorRole } = makeWorld();
    assert.strictEqual(canManageRole(adminMember, moderatorRole).ok, true);
});

test('canManageRole: equal position is DENIED (never >=)', () => {
    const { guild, moderatorRole } = makeWorld();
    const peer = fakeMember(guild, 'u-peer', 1); // same position as moderatorRole
    const result = canManageRole(peer, moderatorRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('canManageRole: lower actor vs higher role is denied even with Administrator', () => {
    const { adminMember, staffRole } = makeWorld();
    // adminMember has the Discord Administrator permission bit, but
    // is below staffRole in the *actual* hierarchy - Administrator
    // must NOT bypass this.
    const result = canManageRole(adminMember, staffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('canManageRole: managed/integration roles are always denied', () => {
    const { staffMember, managedRole } = makeWorld();
    const result = canManageRole(staffMember, managedRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'managed-role');
});

test('canManageRole: @everyone is always denied', () => {
    const { staffMember, everyoneRole } = makeWorld();
    const result = canManageRole(staffMember, everyoneRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'everyone-role');
});

test('canManageRole: server owner bypasses hierarchy for roles', () => {
    const { ownerMember, staffRole } = makeWorld();
    // ownerMember's own highest role is deliberately LOW (position 1),
    // below staffRole (position 3) - but they are guild.ownerId, so
    // they structurally outrank every role regardless.
    assert.strictEqual(canManageRole(ownerMember, staffRole).ok, true);
});

// Canbotmanagerole - bot vs role, never assumed from config

test('canBotManageRole: role below bot is allowed', async () => {
    const { guild, staffRole } = makeWorld();
    const result = await canBotManageRole(guild, staffRole);
    assert.strictEqual(result.ok, true);
});

test('canBotManageRole: role at/above bot is denied', async () => {
    const { guild, staffRole } = makeWorld();
    guild.members.me = { id: 'bot1', roles: { highest: { position: 3 } } }; // equal to staffRole
    const result = await canBotManageRole(guild, staffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'bot-hierarchy');
});

test('canBotManageRole: unresolved bot member is denied, never assumed ok', async () => {
    const { guild, staffRole } = makeWorld();
    guild.members.me = null;
    guild.members.fetchMe = async () => { throw new Error('not cached'); };
    const result = await canBotManageRole(guild, staffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'bot-unresolved');
});

// canManageMember - actor vs member (moderation-style: self always denied)

test('canManageMember: strictly higher actor may manage a lower member', () => {
    const { staffMember, moderatorMember } = makeWorld();
    assert.strictEqual(canManageMember(staffMember, moderatorMember).ok, true);
});

test('canManageMember: equal position is DENIED (never >=)', () => {
    const { guild, moderatorMember } = makeWorld();
    const peer = fakeMember(guild, 'u-peer', 1);
    const result = canManageMember(peer, moderatorMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('canManageMember: self-targeting is always denied', () => {
    const { staffMember } = makeWorld();
    const result = canManageMember(staffMember, staffMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'self');
});

test('canManageMember: the server owner can never be the target, even for Administrator', () => {
    const { adminMember, ownerMember } = makeWorld();
    const result = canManageMember(adminMember, ownerMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'server-owner');
});

test('canManageMember: the server owner as actor bypasses hierarchy', () => {
    const { ownerMember, staffMember } = makeWorld();
    // ownerMember's own role position (1) is below staffMember (3),
    // but being the actual server owner still lets them act.
    assert.strictEqual(canManageMember(ownerMember, staffMember).ok, true);
});

// canAssignRoleToMember - the /addrole-style self-escalation rule

test('spec: Moderator tries /addrole @ModeratorUser Staff -> DENY', () => {
    const { moderatorMember, staffRole, guild } = makeWorld();
    const otherModerator = fakeMember(guild, 'u-mod2', 1);
    const result = canAssignRoleToMember(moderatorMember, otherModerator, staffRole);
    assert.strictEqual(result.ok, false);
});

test('spec: Moderator tries /addrole @Self Staff -> DENY', () => {
    const { moderatorMember, staffRole } = makeWorld();
    const result = canAssignRoleToMember(moderatorMember, moderatorMember, staffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy'); // fails the role check itself
});

test('spec: Administrator tries /addrole @Self Staff -> DENY', () => {
    const { adminMember, staffRole } = makeWorld();
    const result = canAssignRoleToMember(adminMember, adminMember, staffRole);
    assert.strictEqual(result.ok, false);
});

test('spec: Staff tries /addrole @Self Administrator -> ALLOW (Staff outranks Administrator here)', () => {
    const { staffMember, adminRole } = makeWorld();
    // staffRole (3) is above adminRole (2) in this world, matching
    // "ALLOW only if Staff is actually above Administrator in
    // Discord's role hierarchy and all other security checks pass."
    const result = canAssignRoleToMember(staffMember, staffMember, adminRole);
    assert.strictEqual(result.ok, true);
});

test('self-escalation: cannot self-assign a role the actor does not outrank, even self-targeting', () => {
    const { staffMember, guild } = makeWorld();
    const aboveStaffRole = fakeRole(guild, 'role-above-staff', 5); // above staffMember's own position (3)
    const result = canAssignRoleToMember(staffMember, staffMember, aboveStaffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('canAssignRoleToMember: non-self target still needs strict member hierarchy even if role is manageable', () => {
    const { staffMember, guild, moderatorRole } = makeWorld();
    // A peer of staffMember (same position) - staffMember CAN manage
    // moderatorRole itself, but must not be able to hand it to a
    // peer/higher member via that role.
    const peer = fakeMember(guild, 'u-peer', 3);
    const result = canAssignRoleToMember(staffMember, peer, moderatorRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

// assertCanManageRole - full /addrole-style wrapper (tier + hierarchy + bot)

test('assertCanManageRole: denies a non-staff actor at the tier check, before any hierarchy logic', async () => {
    const { guild, staffRole, moderatorMember } = makeWorld();
    const rando = fakeMember(guild, 'u-rando', 0); // no permissions, no staff role
    const result = await assertCanManageRole(rando, moderatorMember, staffRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'not-authorized');
});

test('assertCanManageRole: Administrator permission satisfies the tier but NOT the hierarchy', async () => {
    const { adminMember, staffRole, staffMember } = makeWorld();
    const result = await assertCanManageRole(adminMember, staffMember, staffRole);
    assert.strictEqual(result.ok, false);
    assert.notStrictEqual(result.reason, 'not-authorized'); // passed the tier...
    assert.strictEqual(result.reason, 'hierarchy'); // ...but hierarchy still denies it
});

test('assertCanManageRole: fails when the bot itself cannot manage the role, even if the actor can', async () => {
    const { guild, adminRole, staffMember } = makeWorld();
    guild.members.me = { id: 'bot1', roles: { highest: { position: 1 } } }; // bot now below adminRole (2)
    const target = fakeMember(guild, 'u-target', 0);
    const result = await assertCanManageRole(staffMember, target, adminRole);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'bot-hierarchy');
});

test('assertCanManageRole: full success path', async () => {
    const { guild, adminRole, staffMember } = makeWorld();
    const target = fakeMember(guild, 'u-target', 0);
    const result = await assertCanManageRole(staffMember, target, adminRole);
    assert.strictEqual(result.ok, true);
});

// assertCanModerateMember - full moderation wrapper, spec examples

test('spec: Moderator cannot ban Administrator', async () => {
    const { moderatorMember, adminMember } = makeWorld();
    const result = await assertCanModerateMember(moderatorMember, adminMember);
    assert.strictEqual(result.ok, false);
});

test('spec: Administrator cannot ban/kick/timeout Staff', async () => {
    const { adminMember, staffMember } = makeWorld();
    const result = await assertCanModerateMember(adminMember, staffMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('spec: Staff cannot moderate Staff (equal position)', async () => {
    const { guild, staffMember } = makeWorld();
    const otherStaff = fakeMember(guild, 'u-staff2', 3);
    const result = await assertCanModerateMember(staffMember, otherStaff);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'hierarchy');
});

test('spec: Staff CAN moderate lower roles', async () => {
    const { staffMember, moderatorMember } = makeWorld();
    const result = await assertCanModerateMember(staffMember, moderatorMember);
    assert.strictEqual(result.ok, true);
});

test('server owner is never a valid moderation target, even for an Administrator actor with a bot that also has full hierarchy', async () => {
    const { adminMember, ownerMember } = makeWorld();
    const result = await assertCanModerateMember(adminMember, ownerMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'server-owner');
});

test('cannot self-moderate (e.g. cannot self-ban) even as staff', async () => {
    const { staffMember } = makeWorld();
    const result = await assertCanModerateMember(staffMember, staffMember);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'self');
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
