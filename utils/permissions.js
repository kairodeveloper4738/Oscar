const { PermissionFlagsBits } = require('discord.js');
const app = require('../config/app');
const permission = require('../config/permission');

const roleIds = () => [...app.staffRoleIds, ...Object.values(permission.roles || {})];

function isOwner(x) { return !!x?.id && app.ownerIds.includes(x.id); }
function hasStaffRole(m) { return !!m?.roles?.cache?.some(r => roleIds().includes(r.id)); }

// Developer role check, kept separate from hasStaffRole/canModerate: a
// command that should only ever be run by Oscar's own developers
// (e.g. /prompt-style diagnostics) shouldn't automatically open up to
// every staff member just because canModerate() also returns true for
// admins. Used by utils/commandMeta.js for the `developerOnly` flag.
function isDeveloper(m) { return isOwner(m) || !!m?.roles?.cache?.some(r => (app.developerRoleIds || []).includes(r.id)); }

// "may use this command" tier
//
// canModerate()/canManage()/canUseStaff() below answer ONE question:
// is this person authorized to invoke this command at all? They are
// NOT a hierarchy check and must never be treated as one - passing
// them does not mean the actor may act on any particular member or
// role. Every command that touches a member or a role must ALSO pass
// the hierarchy layer further down this file (canManageRole /
// canManageMember / their bot-side counterparts / the
// assertCanManageRole / assertCanModerateMember wrappers).
//
// Administrator intentionally still satisfies this tier - Discord's
// own permission system says an Administrator may use
// moderation/role commands. What Administrator must NOT do is bypass
// the hierarchy layer below; that distinction is the entire point of
// this refactor (see CORE SECURITY PRINCIPLE in the project notes).

// Real Discord Administrator permission (or a bot owner) - the same
// rule utils/commandMeta.js applies for `adminOnly` commands, exposed
// as a helper for options that are admin-only inside an otherwise
// staff-level command (e.g. /snipe user:).
function isAdministrator(m) { return isOwner(m) || !!m?.permissions?.has?.(PermissionFlagsBits.Administrator); }

function canModerate(m) { return isOwner(m) || !!m?.permissions?.has?.(PermissionFlagsBits.Administrator) || !!m?.permissions?.has?.(PermissionFlagsBits.ModerateMembers) || hasStaffRole(m); }
function canManage(m, p = PermissionFlagsBits.ManageGuild) { return isOwner(m) || !!m?.permissions?.has?.(PermissionFlagsBits.Administrator) || !!m?.permissions?.has?.(p) || hasStaffRole(m); }
function canUseStaff(m) { return canModerate(m); }

// Hierarchy / target-safety layer
//
// Everything below answers: "given Discord's ACTUAL role positions,
// may this specific actor/bot act on this specific member/role?"
//
// Rules (never invert these - equal position is always a denial):
//   targetRole.position   < actor.roles.highest.position  -> role ok
//   targetMember.roles.highest.position < actor.roles.highest.position -> member ok
//
// This layer never looks at config/permission.js for ordering (that
// file only tells us which role IDs count as "staff" for the tier
// check above - it is not a hierarchy). It never treats
// Administrator, ManageRoles, or any other Discord permission as a
// bypass. The only bypass is the actual Discord server owner, who
// structurally outranks every role and every member by definition.
//
// Every helper here returns a small { ok, reason } result and never
// throws, so callers can always produce a clean user-facing message
// via denyMessage() instead of leaking a stack trace to Discord.

function highestPosition(member) {
    return member?.roles?.highest?.position ?? -1;
}

function isEveryoneRole(role) {
    return !!role && role.id === role.guild?.id;
}

// Resolves the guild's own member object for the bot, fetching if the
// cache doesn't already have it (guild.members.me can briefly be null
// right after startup or a cache eviction). Returns null if it truly
// can't be resolved - callers must treat null as "assume no
// permission", never as "assume it's fine".
async function resolveBotMember(guild) {
    if (!guild) return null;
    if (guild.members.me) return guild.members.me;

    try {
        return await guild.members.fetchMe();
    } catch {
        return null;
    }
}

function isProtectedOwner(guild, targetMember) {
    return !!guild && !!targetMember && targetMember.id === guild.ownerId;
}

// Role hierarchy
//
// May actorMember manage (assign/remove) this specific role? The
// server owner always may (they structurally outrank every role).
// Everyone else must be strictly above the role - equal position is
// denied, and Administrator is not consulted at all here.

function canManageRole(actorMember, role) {
    if (!actorMember || !role) return { ok: false, reason: 'missing-input' };
    if (role.managed) return { ok: false, reason: 'managed-role' };
    if (isEveryoneRole(role)) return { ok: false, reason: 'everyone-role' };
    if (actorMember.guild.ownerId === actorMember.id) return { ok: true };

    if (!(role.position < highestPosition(actorMember))) {
        return { ok: false, reason: 'hierarchy' };
    }

    return { ok: true };
}

// May the bot itself manage this role, purely by Discord's real,
// live hierarchy? Never assumed/derived from configuration.
async function canBotManageRole(guild, role) {
    if (!role) return { ok: false, reason: 'missing-input' };
    if (role.managed) return { ok: false, reason: 'managed-role' };
    if (isEveryoneRole(role)) return { ok: false, reason: 'everyone-role' };

    const botMember = await resolveBotMember(guild);
    if (!botMember) return { ok: false, reason: 'bot-unresolved' };

    if (!(role.position < highestPosition(botMember))) {
        return { ok: false, reason: 'bot-hierarchy' };
    }

    return { ok: true };
}

// Member hierarchy
//
// May actorMember moderate/manage targetMember at all, purely by
// role position? Used for moderation commands (ban/kick/timeout/...)
// where self-targeting must always be denied.

function canManageMember(actorMember, targetMember) {
    if (!actorMember || !targetMember) return { ok: false, reason: 'missing-input' };
    if (isProtectedOwner(actorMember.guild, targetMember)) return { ok: false, reason: 'server-owner' };
    if (targetMember.id === actorMember.id) return { ok: false, reason: 'self' };
    if (actorMember.guild.ownerId === actorMember.id) return { ok: true };

    if (!(highestPosition(targetMember) < highestPosition(actorMember))) {
        return { ok: false, reason: 'hierarchy' };
    }

    return { ok: true };
}

async function canBotManageMember(guild, targetMember) {
    if (!targetMember) return { ok: false, reason: 'missing-input' };
    if (isProtectedOwner(guild, targetMember)) return { ok: false, reason: 'server-owner' };

    const botMember = await resolveBotMember(guild);
    if (!botMember) return { ok: false, reason: 'bot-unresolved' };
    if (targetMember.id === botMember.id) return { ok: false, reason: 'self-bot' };

    if (!(highestPosition(targetMember) < highestPosition(botMember))) {
        return { ok: false, reason: 'bot-hierarchy' };
    }

    return { ok: true };
}

// Role-assignment member check
//
// /addrole, /removerole and /roleall need a variant of the member
// check above: unlike moderation, self-targeting a role is not
// automatically illegal (a Staff member may be allowed to grant
// themselves a role they genuinely outrank) - what must actually be
// prevented is self-ESCALATION, i.e. granting/removing a role the
// actor does not have the authority to manage. canManageRole() above
// already enforces that. So for self-targeting we rely on the role
// check alone; for any other target we additionally require the
// normal strict member hierarchy, per the project's stricter-than-
// Discord policy (an actor should not be able to touch the roles of
// a peer or higher-ranked member even via a role they could
// otherwise manage).

function canAssignRoleToMember(actorMember, targetMember, role) {
    const roleCheck = canManageRole(actorMember, role);
    if (!roleCheck.ok) return roleCheck;

    if (!targetMember) return { ok: false, reason: 'missing-input' };
    if (isProtectedOwner(actorMember.guild, targetMember)) return { ok: false, reason: 'server-owner' };
    if (actorMember.guild.ownerId === actorMember.id) return { ok: true };
    if (targetMember.id === actorMember.id) return { ok: true }; // role check above already gates this

    if (!(highestPosition(targetMember) < highestPosition(actorMember))) {
        return { ok: false, reason: 'hierarchy' };
    }

    return { ok: true };
}

// Denial messages

const DENY_MESSAGES = {
    'missing-input': 'That member or role could not be resolved.',
    'managed-role': 'Managed/integration roles cannot be manually assigned or removed.',
    'everyone-role': 'The `@everyone` role cannot be managed this way.',
    'server-owner': 'The server owner cannot be moderated or role-managed.',
    'self': 'You cannot target yourself with this action.',
    'self-bot': 'I cannot target myself with this action.',
    'hierarchy': 'Your highest role must be strictly above the target for this action. Administrator does not override this.',
    'bot-hierarchy': "I can't perform this action - my highest role must be strictly above the target.",
    'bot-unresolved': "I couldn't resolve my own member object in this server. Try again shortly.",
    'not-authorized': 'You do not have permission to use this command.'
};

function denyMessage(result) {
    return DENY_MESSAGES[result?.reason] || DENY_MESSAGES['not-authorized'];
}

// Assert wrappers
//
// Combine the "may use this command" tier with the hierarchy layer
// in the correct order (tier -> actor hierarchy -> bot hierarchy) so
// individual commands don't have to re-derive that ordering. Both
// halves must pass. Never throw.

// Role commands (/addrole, /removerole, /roleall per-member check).
async function assertCanManageRole(actorMember, targetMember, role) {
    if (!canUseStaff(actorMember)) {
        return { ok: false, reason: 'not-authorized' };
    }

    const memberCheck = canAssignRoleToMember(actorMember, targetMember, role);
    if (!memberCheck.ok) return memberCheck;

    const botRoleCheck = await canBotManageRole(actorMember.guild, role);
    if (!botRoleCheck.ok) return botRoleCheck;

    const botMemberCheck = await canBotManageMember(actorMember.guild, targetMember);
    if (!botMemberCheck.ok) return botMemberCheck;

    return { ok: true };
}

// Moderation commands (/ban, /kick, /timeout, /warn, /nick, ...).
async function assertCanModerateMember(actorMember, targetMember) {
    if (!canModerate(actorMember)) {
        return { ok: false, reason: 'not-authorized' };
    }

    const actorCheck = canManageMember(actorMember, targetMember);
    if (!actorCheck.ok) return actorCheck;

    const botCheck = await canBotManageMember(actorMember.guild, targetMember);
    if (!botCheck.ok) return botCheck;

    return { ok: true };
}

module.exports = {
    isOwner,
    isDeveloper,
    hasStaffRole,
    isAdministrator,
    canModerate,
    canManage,
    canUseStaff,

    highestPosition,
    isEveryoneRole,
    resolveBotMember,
    isProtectedOwner,

    canManageRole,
    canBotManageRole,
    canManageMember,
    canBotManageMember,
    canAssignRoleToMember,

    assertCanManageRole,
    assertCanModerateMember,
    denyMessage
};
