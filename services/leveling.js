'use strict';

const database = require('./database');

const DEFAULTS = {
    announce: 'same',
    channel_id: null,
    message: null,
    xp_min: 15,
    xp_max: 25,
    cooldown: 60,
    keep_roles: 1,
    voice_xp: 1,
    voice_xp_rate: 5
};

const EDITABLE = Object.keys(DEFAULTS);
const designs = require('./messageDesigns');
const DEFAULT_MESSAGE = '{user} reached level {level}.';

const lastGain = new Map();

function db() {
    return database.db;
}

// Settings are read for every message, so they are cached and the cache is
// dropped whenever a setting changes.
const configCache = new Map();

function getConfig(guildId) {
    let cfg = configCache.get(guildId);

    if (!cfg) {
        const row = db().prepare('SELECT * FROM level_config WHERE guild_id = ?').get(guildId);
        cfg = { ...DEFAULTS, ...(row || {}) };
        configCache.set(guildId, cfg);
    }

    return { ...cfg };
}

function setConfig(guildId, patch) {
    db().prepare('INSERT OR IGNORE INTO level_config (guild_id) VALUES (?)').run(guildId);
    for (const [key, value] of Object.entries(patch)) {
        if (!EDITABLE.includes(key)) continue;
        db().prepare(`UPDATE level_config SET ${key} = ? WHERE guild_id = ?`).run(value, guildId);
    }
    configCache.delete(guildId);
    return getConfig(guildId);
}

function rewards(guildId) {
    return db()
        .prepare('SELECT level, role_id FROM level_rewards WHERE guild_id = ? ORDER BY level')
        .all(guildId);
}

function addReward(guildId, level, roleId) {
    db()
        .prepare(
            'INSERT INTO level_rewards (guild_id, level, role_id) VALUES (?, ?, ?) ' +
            'ON CONFLICT(guild_id, level) DO UPDATE SET role_id = excluded.role_id'
        )
        .run(guildId, level, roleId);
}

function removeReward(guildId, level) {
    return db()
        .prepare('DELETE FROM level_rewards WHERE guild_id = ? AND level = ?')
        .run(guildId, level).changes > 0;
}

const ignoredCache = new Map();

function ignoredSet(guildId) {
    let set = ignoredCache.get(guildId);

    if (!set) {
        set = new Set(
            db().prepare('SELECT channel_id FROM level_ignored WHERE guild_id = ?').all(guildId).map(row => row.channel_id)
        );
        ignoredCache.set(guildId, set);
    }

    return set;
}

function isIgnored(guildId, channelId) {
    return ignoredSet(guildId).has(channelId);
}

// Returns true when the channel is now ignored.
function toggleIgnored(guildId, channelId) {
    ignoredCache.delete(guildId);

    if (isIgnored(guildId, channelId)) {
        db().prepare('DELETE FROM level_ignored WHERE guild_id = ? AND channel_id = ?').run(guildId, channelId);
        ignoredCache.delete(guildId);
        return false;
    }

    db().prepare('INSERT INTO level_ignored (guild_id, channel_id) VALUES (?, ?)').run(guildId, channelId);
    ignoredCache.delete(guildId);
    return true;
}

function ignoredChannels(guildId) {
    return db()
        .prepare('SELECT channel_id FROM level_ignored WHERE guild_id = ?')
        .all(guildId)
        .map(row => row.channel_id);
}

// XP MULTIPLIERS
//
// A multiplier can apply to the whole server, to a role, or to a channel.
// They combine as: server x highest role x channel. The result is capped.

const MIN_MULTIPLIER = 0.1;
const MAX_MULTIPLIER = 10;
const MULTIPLIER_KINDS = ['global', 'role', 'channel'];
const multiplierCache = new Map();

function multiplierTable(guildId) {
    let table = multiplierCache.get(guildId);

    if (!table) {
        table = { global: 1, role: new Map(), channel: new Map() };

        for (const row of db().prepare('SELECT kind, target_id, multiplier FROM level_multipliers WHERE guild_id = ?').all(guildId)) {
            if (row.kind === 'global') table.global = row.multiplier;
            else table[row.kind].set(row.target_id, row.multiplier);
        }

        multiplierCache.set(guildId, table);
    }

    return table;
}

function listMultipliers(guildId) {
    return db().prepare('SELECT kind, target_id, multiplier FROM level_multipliers WHERE guild_id = ? ORDER BY kind, target_id').all(guildId);
}

function setMultiplier(guildId, kind, targetId, value) {
    if (!MULTIPLIER_KINDS.includes(kind)) throw new Error('Invalid multiplier kind');
    if (!(value >= MIN_MULTIPLIER && value <= MAX_MULTIPLIER)) throw new Error('Multiplier out of range');

    db().prepare(
        'INSERT INTO level_multipliers (guild_id, kind, target_id, multiplier) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(guild_id, kind, target_id) DO UPDATE SET multiplier = excluded.multiplier'
    ).run(guildId, kind, kind === 'global' ? '' : targetId, value);

    multiplierCache.delete(guildId);
}

function removeMultiplier(guildId, kind, targetId) {
    multiplierCache.delete(guildId);
    return db().prepare('DELETE FROM level_multipliers WHERE guild_id = ? AND kind = ? AND target_id = ?')
        .run(guildId, kind, kind === 'global' ? '' : targetId).changes > 0;
}

function multiplierFor(guildId, member, channelId) {
    const table = multiplierTable(guildId);
    let role = 1;

    if (member?.roles?.cache && table.role.size) {
        for (const [roleId, value] of table.role) {
            if (member.roles.cache.has(roleId) && value > role) role = value;
        }
    }

    const total = table.global * role * (table.channel.get(channelId) ?? 1);
    return Math.min(Math.max(total, 0), MAX_MULTIPLIER);
}

// IGNORED ROLES

const ignoredRoleCache = new Map();

function ignoredRoleSet(guildId) {
    let set = ignoredRoleCache.get(guildId);

    if (!set) {
        set = new Set(db().prepare('SELECT role_id FROM level_ignored_roles WHERE guild_id = ?').all(guildId).map(r => r.role_id));
        ignoredRoleCache.set(guildId, set);
    }

    return set;
}

function ignoredRoles(guildId) {
    return [...ignoredRoleSet(guildId)];
}

// Returns true when the role is now ignored.
function toggleIgnoredRole(guildId, roleId) {
    const now = !ignoredRoleSet(guildId).has(roleId);

    if (now) db().prepare('INSERT INTO level_ignored_roles (guild_id, role_id) VALUES (?, ?)').run(guildId, roleId);
    else db().prepare('DELETE FROM level_ignored_roles WHERE guild_id = ? AND role_id = ?').run(guildId, roleId);

    ignoredRoleCache.delete(guildId);
    return now;
}

function hasIgnoredRole(guildId, member) {
    const set = ignoredRoleSet(guildId);
    if (!set.size || !member?.roles?.cache) return false;

    for (const roleId of set) {
        if (member.roles.cache.has(roleId)) return true;
    }

    return false;
}

function progress(guildId, userId) {
    const row = database.xp(guildId, userId);
    const ahead = db()
        .prepare(
            'SELECT COUNT(*) AS n FROM xp_users WHERE guild_id = ? AND (level > ? OR (level = ? AND xp > ?))'
        )
        .get(guildId, row.level, row.level, row.xp).n;

    return {
        level: row.level,
        xp: row.xp,
        need: database.requiredXP(row.level),
        messages: row.messages || 0,
        rank: ahead + 1
    };
}

function format(template, member, level) {
    return (template || DEFAULT_MESSAGE)
        .replaceAll('{user}', `<@${member.id}>`)
        .replaceAll('{username}', member.user?.username ?? 'member')
        .replaceAll('{level}', String(level));
}

async function giveRewards(member, level, keepRoles) {
    const guild = member.guild;
    const owed = rewards(guild.id).filter(r => r.level <= level);
    if (!owed.length) return;

    const everyReward = rewards(guild.id).map(r => r.role_id);
    const wanted = keepRoles ? owed.map(r => r.role_id) : [owed[owed.length - 1].role_id];
    const add = wanted.filter(id => !member.roles.cache.has(id));
    const remove = keepRoles ? [] : everyReward.filter(id => !wanted.includes(id) && member.roles.cache.has(id));

    const usable = ids => ids.filter(id => guild.roles.cache.get(id)?.editable);
    if (add.length) await member.roles.add(usable(add), 'Level reward').catch(() => {});
    if (remove.length) await member.roles.remove(usable(remove), 'Level reward replaced').catch(() => {});
}

/**
 * What a level-up looks like. A server that saved a design on the dashboard gets
 * it, with a progress bar if it wants one. Others keep the one-line message.
 */
function levelUpPayload(guild, member, cfg, level, xp) {
    if (!designs.exists(guild.id, 'levelup')) {
        return { content: format(cfg.message, member, level), allowedMentions: { users: [member.id] } };
    }

    const design = designs.get(guild.id, 'levelup');
    const ctx = designs.contextFor(member, guild, { level, progress: xp === undefined ? null : { xp, need: database.requiredXP(level) } });
    return designs.render(design, ctx);
}

async function announce(message, cfg, level, xp) {
    if (cfg.announce === 'off') return;

    const target = cfg.announce === 'channel'
        ? message.guild.channels.cache.get(cfg.channel_id)
        : message.channel;
    if (!target?.send) return;

    const member = message.member ?? { id: message.author.id, user: message.author };
    const sent = await target.send(levelUpPayload(message.guild, member, cfg, level, xp)).catch(() => null);
    if (sent) designs.scheduleDelete(sent, designs.get(message.guild.id, 'levelup'));
}

function prune(now) {
    if (lastGain.size < 5000) return;
    for (const [key, time] of lastGain) {
        if (now - time > 3600 * 1000) lastGain.delete(key);
    }
}

async function handleMessage(message, now = Date.now(), random = Math.random) {
    if (!message.guild || message.author.bot || message.webhookId) return null;
    if (!message.content && !message.attachments?.size) return null;

    const guildId = message.guild.id;

    const cfg = getConfig(guildId);
    const channelId = message.channel.isThread?.() ? message.channel.parentId : message.channel.id;
    if (isIgnored(guildId, channelId)) return null;
    if (hasIgnoredRole(guildId, message.member)) return null;

    const key = `${guildId}:${message.author.id}`;
    const last = lastGain.get(key);
    if (last && now - last < cfg.cooldown * 1000) return null;
    lastGain.set(key, now);
    prune(now);

    const base = cfg.xp_min + Math.floor(random() * (cfg.xp_max - cfg.xp_min + 1));
    const multiplier = multiplierFor(guildId, message.member, channelId);
    if (multiplier <= 0) return null;

    const amount = Math.max(1, Math.round(base * multiplier));
    const result = database.addXP(guildId, message.author.id, amount);

    if (result.gained > 0) {
        await announce(message, cfg, result.level, result.xp);
        if (message.member) await giveRewards(message.member, result.level, !!cfg.keep_roles);
    }

    return result;
}


// VOICE XP
//
// Once a minute, members sitting in a voice channel with at least one other
// person earn XP. Deafened members, bots, the AFK channel, ignored channels
// and ignored roles earn nothing. Level-ups from voice are announced only
// when announcements go to a fixed channel; rewards are always given.

const VOICE_TICK_MS = 60 * 1000;

function voiceEligible(guild, voiceState) {
    const member = voiceState.member;

    if (!member || member.user.bot) return false;
    if (voiceState.selfDeaf || voiceState.serverDeaf) return false;
    if (!voiceState.channelId || voiceState.channelId === guild.afkChannelId) return false;
    if (isIgnored(guild.id, voiceState.channelId)) return false;
    if (hasIgnoredRole(guild.id, member)) return false;

    return true;
}

async function awardVoiceForGuild(guild) {
    const cfg = getConfig(guild.id);
    if (!cfg.voice_xp) return 0;

    const byChannel = new Map();

    for (const state of guild.voiceStates.cache.values()) {
        if (!voiceEligible(guild, state)) continue;
        if (!byChannel.has(state.channelId)) byChannel.set(state.channelId, []);
        byChannel.get(state.channelId).push(state);
    }

    let awarded = 0;

    for (const [channelId, states] of byChannel) {
        // Sitting alone in a channel does not earn XP.
        if (states.length < 2) continue;

        for (const state of states) {
            const multiplier = multiplierFor(guild.id, state.member, channelId);
            if (multiplier <= 0) continue;

            const amount = Math.max(1, Math.round(cfg.voice_xp_rate * multiplier));
            const result = database.addXP(guild.id, state.member.id, amount, false);

            db().prepare('UPDATE xp_users SET voice_seconds = voice_seconds + ? WHERE guild_id = ? AND user_id = ?')
                .run(Math.round(VOICE_TICK_MS / 1000), guild.id, state.member.id);

            awarded += 1;

            if (result.gained > 0) {
                await giveRewards(state.member, result.level, !!cfg.keep_roles);

                if (cfg.announce === 'channel') {
                    const target = guild.channels.cache.get(cfg.channel_id);
                    await target?.send?.(levelUpPayload(guild, state.member, cfg, result.level, result.xp)).catch(() => {});
                }
            }
        }
    }

    return awarded;
}

let voiceTimer = null;

function startVoiceXp(client) {
    if (voiceTimer) return;

    voiceTimer = setInterval(async () => {
        for (const guild of client.guilds.cache.values()) {
            try {
                await awardVoiceForGuild(guild);
            } catch (error) {
                require('../utils/logger').warn(`Voice XP failed in ${guild.name}`, { error: error.message });
            }
        }
    }, VOICE_TICK_MS);

    voiceTimer.unref?.();
}

module.exports = {
    levelUpPayload,
    MIN_MULTIPLIER,
    MAX_MULTIPLIER,
    MULTIPLIER_KINDS,
    listMultipliers,
    setMultiplier,
    removeMultiplier,
    multiplierFor,
    ignoredRoles,
    toggleIgnoredRole,
    hasIgnoredRole,
    awardVoiceForGuild,
    startVoiceXp,
    DEFAULTS,
    DEFAULT_MESSAGE,
    getConfig,
    setConfig,
    rewards,
    addReward,
    removeReward,
    isIgnored,
    toggleIgnored,
    ignoredChannels,
    progress,
    format,
    giveRewards,
    handleMessage
};
