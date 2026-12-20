'use strict';

// Command metadata / visibility
//
// Small, opt-in metadata convention layered on top of the existing
// command loader (index.js) instead of replacing it. A command file
// can export an optional `meta` object next to `data`/`execute`:
//
//   module.exports.meta = {
//       category: 'Moderation',
//       staffOnly: true,
//       usage: '/ban <user> [reason]',
//       examples: ['/ban @user Spamming in general'],
//       relatedCommands: ['kick', 'timeout']
//   };
//
// Nothing here requires editing every command file. Commands that
// don't export `meta` still get a sensible category (FALLBACK_CATEGORY
// below) and an accurate permission label derived from the
// `default_member_permissions` already set on their SlashCommandBuilder
// - which is the real, enforced permission, not a guess. This module
// is the single place /help (and anything else that needs to reason
// about "can this user see/use this command") should go through, so a
// second permission system never grows next to utils/permissions.js.
//

const { PermissionsBitField } = require('discord.js');
const { isOwner, isDeveloper, canManage } = require('./permissions');

const CATEGORY_ORDER = [
    'Getting Started',
    'Community',
    'Utility',
    'Voice',
    'Support',
    'Giveaways',
    'Server Management',
    'Moderation',
    'Staff',
    'Developer'
];

const CATEGORY_DESCRIPTIONS = {
    'Getting Started': 'The basics - checking Oscar is alive and finding your way around.',
    'Community': 'Activity stats, leaderboards, and AFK status.',
    'Utility': 'Lookups and small everyday tools.',
    'Voice': 'Manage your own temporary voice channel.',
    'Support': 'The Oscar ticket/support system.',
    'Giveaways': 'Create and manage Oscar giveaways.',
    'Server Management': 'Configure Oscar systems for this server.',
    'Moderation': 'Keep the server safe and tidy.',
    'Staff': 'Tools for the Oscar staff team.',
    'Developer': 'Internal tooling for Oscar developers.'
};

// Fallback category for commands that don't export their own
// `meta.category` yet, keyed by the command's registered slash name
// (command.data.name) - the one identifier every command already has.
// New commands should prefer exporting `meta` directly rather than
// growing this map.
const FALLBACK_CATEGORY = {
    help: 'Getting Started',
    ping: 'Getting Started',
    uptime: 'Getting Started',

    lb: 'Community',
    message: 'Community',
    afk: 'Community',

    userinfo: 'Utility',
    channelinfo: 'Utility',
    serverinfo: 'Utility',
    servericon: 'Utility',
    serverbanner: 'Utility',
    membercount: 'Utility',
    avatar: 'Utility',
    banner: 'Utility',
    role: 'Utility',
    remind: 'Utility',

    voice: 'Voice',

    'ticket-panel': 'Support',

    serverconfig: 'Server Management',
    autorole: 'Server Management',
    welcome: 'Server Management',
    goodbye: 'Server Management',
    starboard: 'Server Management',
    'voice-setup': 'Server Management',

    ban: 'Moderation',
    kick: 'Moderation',
    timeout: 'Moderation',
    untimeout: 'Moderation',
    mute: 'Moderation',
    unmute: 'Moderation',
    warn: 'Moderation',
    warnings: 'Moderation',
    clearwarns: 'Moderation',
    clear: 'Moderation',
    purge: 'Moderation',
    lock: 'Moderation',
    unlock: 'Moderation',
    lockdown: 'Moderation',
    unlockdown: 'Moderation',
    slowmode: 'Moderation',
    softban: 'Moderation',
    unban: 'Moderation',
    nick: 'Moderation',
    clearnick: 'Moderation',
    addrole: 'Moderation',
    removerole: 'Moderation',
    roleall: 'Moderation',
    voicekick: 'Moderation',
    say: 'Moderation',

    staffactivity: 'Staff',

    test: 'Developer'
};

// Commands registered purely so the interaction router can resolve
// them by name for button handling (see ticket-claim.js etc.) and are
// never meant to be typed by anyone. Reuses the project's existing
// "[Internal]" description-prefix convention instead of hard-coding a
// second list of the same command names here.
function isInternalOnly(command) {
    return /^\[internal\]/i.test(command?.data?.description || '');
}

function getMeta(command) {
    const explicit = command?.meta || {};
    const name = command?.data?.name;

    return {
        category: explicit.category || FALLBACK_CATEGORY[name] || 'Utility',
        staffOnly: !!explicit.staffOnly,
        adminOnly: !!explicit.adminOnly,
        developerOnly: !!explicit.developerOnly,
        disabled: !!explicit.disabled,
        usage: explicit.usage || null,
        examples: Array.isArray(explicit.examples) ? explicit.examples : [],
        relatedCommands: Array.isArray(explicit.relatedCommands) ? explicit.relatedCommands : []
    };
}

function humanizePermission(flagName) {
    return String(flagName)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .trim();
}

// The permission label shown in /help. Prefers explicit meta flags;
// otherwise falls back to the actual `default_member_permissions` set
// on the command's SlashCommandBuilder, which is what Discord itself
// enforces - so the label can never drift from reality.
function permissionLabel(command) {
    const meta = getMeta(command);

    if (meta.developerOnly) return 'Oscar developers only';
    if (meta.adminOnly) return 'Administrators only';
    if (meta.staffOnly) return 'Staff only';

    try {
        const json = command.data.toJSON();

        if (json.default_member_permissions) {
            const bits = new PermissionsBitField(BigInt(json.default_member_permissions));
            const names = bits.toArray().map(humanizePermission);

            if (names.length) {
                return `Requires ${names.join(', ')}`;
            }
        }
    } catch {
        // Malformed/unknown bitfield - fail open to "Everyone" rather
        // than block the whole help view over a display label.
    }

    return 'Everyone';
}

// Server-side visibility check. Never trust that a command being
// listed means the viewer can run it - re-derive it every time from
// the same permission primitives the rest of the bot already uses.
function memberCanUseCommand(command, interaction) {
    if (!command || isInternalOnly(command)) {
        return false;
    }

    const meta = getMeta(command);

    if (meta.disabled) {
        return false;
    }

    const member = interaction.member;

    if (meta.developerOnly) {
        return isDeveloper(member);
    }

    if (meta.adminOnly) {
        return isOwner(member) || !!member?.permissions?.has?.(PermissionsBitField.Flags.Administrator);
    }

    if (meta.staffOnly) {
        return canManage(member);
    }

    try {
        const json = command.data.toJSON();

        if (json.default_member_permissions) {
            const required = new PermissionsBitField(BigInt(json.default_member_permissions));

            if (!isOwner(member) && !member?.permissions?.has?.(required)) {
                return false;
            }
        }
    } catch {
        // Unknown bitfield shape - don't let a display concern hide a
        // command that would otherwise work; Discord's own permission
        // enforcement is the real gate at execution time regardless.
    }

    return true;
}

// Builds an ordered Map<category, command[]> of everything the
// invoking member can currently see, sorted by CATEGORY_ORDER first
// and alphabetically within each category.
function buildVisibleCategories(client, interaction) {
    const byCategory = new Map();

    for (const command of client.commands.values()) {
        if (!memberCanUseCommand(command, interaction)) {
            continue;
        }

        const meta = getMeta(command);

        if (!byCategory.has(meta.category)) {
            byCategory.set(meta.category, []);
        }

        byCategory.get(meta.category).push(command);
    }

    for (const list of byCategory.values()) {
        list.sort((a, b) => a.data.name.localeCompare(b.data.name));
    }

    const orderedKeys = [
        ...CATEGORY_ORDER.filter(key => byCategory.has(key)),
        ...[...byCategory.keys()].filter(key => !CATEGORY_ORDER.includes(key)).sort()
    ];

    const ordered = new Map();
    for (const key of orderedKeys) {
        ordered.set(key, byCategory.get(key));
    }

    return ordered;
}

module.exports = {
    CATEGORY_DESCRIPTIONS,
    isInternalOnly,
    getMeta,
    permissionLabel,
    memberCanUseCommand,
    buildVisibleCategories
};
