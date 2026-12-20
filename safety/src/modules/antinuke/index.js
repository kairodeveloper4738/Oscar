const { AuditLogEvent, ChannelType, PermissionFlagsBits: P, PermissionsBitField } = require('discord.js');
const store = require('../../utils/store');
const rate = require('../../utils/rate');
const { embed, sendLog } = require('../../utils/logger');

// Permissions that let someone take over the server
const DANGEROUS = P.Administrator | P.ManageGuild | P.ManageRoles;

// What counts as a "destructive burst". Limit = nukeLimit x mult, going OVER it triggers anti-nuke.
const CATS = {
  [AuditLogEvent.ChannelDelete]: { key: 'channelDelete', label: 'Mass channel deletion', mult: 1 },
  [AuditLogEvent.ChannelCreate]: { key: 'channelCreate', label: 'Mass channel creation', mult: 2 },
  [AuditLogEvent.RoleDelete]: { key: 'roleDelete', label: 'Mass role deletion', mult: 1 },
  [AuditLogEvent.RoleCreate]: { key: 'roleCreate', label: 'Mass role creation', mult: 2 },
  [AuditLogEvent.MemberBanAdd]: { key: 'ban', label: 'Mass banning', mult: 2 },
  [AuditLogEvent.MemberKick]: { key: 'kick', label: 'Mass kicking', mult: 2 },
  [AuditLogEvent.WebhookCreate]: { key: 'webhook', label: 'Mass webhook creation', mult: 2 },
};

const SNAP_TTL = 15 * 60 * 1000;
const LOOKBACK_MS = 60 * 1000;
const snapshots = { channel: new Map(), role: new Map() }; // id -> { at, data }
const targets = new Map(); // guild:exec:cat -> [{ id, t }]
const punished = new Map(); // guild:exec -> timestamp

const sleep = ms => new Promise(r => setTimeout(r, ms));

function isTrusted(guild, userId, s) {
  return userId === guild.ownerId || userId === guild.client.user.id || s.trustedIds.includes(userId);
}

function toBits(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'string' || typeof v === 'number') {
    try {
      return BigInt(v);
    } catch {
      return 0n;
    }
  }
  if (v && v.bitfield !== undefined) return BigInt(v.bitfield);
  return 0n;
}

const permNames = bits => new PermissionsBitField(bits).toArray().join(', ');

async function notify(guild, e) {
  sendLog(guild, e);
  const owner = await guild.fetchOwner().catch(() => null);
  if (owner) owner.send({ embeds: [e] }).catch(() => {});
}

// Snapshots (so deleted channels / roles can be rebuilt)
function remember(map, id, data) {
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at > SNAP_TTL) map.delete(k);
  if (map.size > 500) map.delete(map.keys().next().value);
  map.set(id, { at: now, data });
}

function snapshotChannel(ch) {
  if (ch.isThread?.()) return;
  remember(snapshots.channel, ch.id, {
    id: ch.id,
    name: ch.name,
    type: ch.type,
    parentId: ch.parentId ?? null,
    position: ch.rawPosition ?? ch.position ?? 0,
    topic: ch.topic ?? undefined,
    nsfw: ch.nsfw ?? undefined,
    rateLimitPerUser: ch.rateLimitPerUser ?? undefined,
    bitrate: ch.bitrate ?? undefined,
    userLimit: ch.userLimit ?? undefined,
    overwrites: [...(ch.permissionOverwrites?.cache.values() ?? [])].map(o => ({
      id: o.id,
      type: o.type,
      allow: o.allow.bitfield.toString(),
      deny: o.deny.bitfield.toString(),
    })),
  });
}

function snapshotRole(role) {
  if (role.managed) return;
  remember(snapshots.role, role.id, {
    id: role.id,
    name: role.name,
    color: role.color,
    hoist: role.hoist,
    mentionable: role.mentionable,
    permissions: role.permissions.bitfield.toString(),
    position: role.rawPosition ?? role.position ?? 0,
  });
}

async function getSnap(kind, id) {
  for (let i = 0; i < 6; i++) {
    const s = snapshots[kind].get(id);
    if (s) return s.data;
    await sleep(500); // the delete event can arrive a moment after the audit-log entry
  }
  return null;
}

async function restoreChannels(guild, ids, reason) {
  const snaps = (await Promise.all(ids.map(id => getSnap('channel', id)))).filter(Boolean);
  const isCat = d => (d.type === ChannelType.GuildCategory ? 1 : 0);
  snaps.sort((a, b) => isCat(b) - isCat(a) || a.position - b.position);

  const idMap = new Map();
  let created = 0;
  for (const d of snaps) {
    if (guild.channels.cache.has(d.id)) continue;
    const parent = d.parentId ? idMap.get(d.parentId) || (guild.channels.cache.has(d.parentId) ? d.parentId : null) : null;
    const overwrites = d.overwrites
      .filter(o => (o.type === 0 ? guild.roles.cache.has(o.id) : guild.members.cache.has(o.id)))
      .map(o => ({ id: o.id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) }));
    const opts = {
      name: d.name,
      type: d.type,
      parent,
      topic: d.topic,
      nsfw: d.nsfw,
      rateLimitPerUser: d.rateLimitPerUser,
      bitrate: d.bitrate,
      userLimit: d.userLimit,
      position: d.position,
      reason,
    };
    let ch = await guild.channels.create({ ...opts, permissionOverwrites: overwrites }).catch(() => null);
    if (!ch) ch = await guild.channels.create(opts).catch(() => null);
    if (ch) {
      idMap.set(d.id, ch.id);
      created++;
    }
  }
  return created;
}

async function restoreRoles(guild, ids, reason) {
  const snaps = (await Promise.all(ids.map(id => getSnap('role', id)))).filter(Boolean);
  let created = 0;
  for (const d of snaps) {
    if (guild.roles.cache.has(d.id)) continue;
    const role = await guild.roles
      .create({ name: d.name, color: d.color, hoist: d.hoist, mentionable: d.mentionable, permissions: BigInt(d.permissions), reason })
      .catch(() => null);
    if (role) {
      created++;
      await role.setPosition(d.position, { reason }).catch(() => {});
    }
  }
  return created;
}

// Undo what the attacker did: rebuild deleted stuff, delete stuff they created, unban their victims.
async function reverse(guild, catKey, ids, reason) {
  const out = { done: 0, failed: 0 };
  if (!ids.length) return out;
  const tally = p => p.then(() => out.done++).catch(() => out.failed++);
  try {
    if (catKey === 'channelDelete') out.done = await restoreChannels(guild, ids, reason);
    else if (catKey === 'roleDelete') out.done = await restoreRoles(guild, ids, reason);
    else if (catKey === 'channelCreate') {
      for (const id of ids) {
        const c = guild.channels.cache.get(id);
        if (c) await tally(c.delete(reason));
      }
    } else if (catKey === 'roleCreate') {
      for (const id of ids) {
        const r = guild.roles.cache.get(id);
        if (r) await tally(r.delete(reason));
      }
    } else if (catKey === 'webhook') {
      const hooks = await guild.fetchWebhooks().catch(() => null);
      if (hooks) {
        for (const id of ids) {
          const h = hooks.get(id);
          if (h) await tally(h.delete(reason));
        }
      }
    } else if (catKey === 'ban') {
      for (const id of ids) await tally(guild.members.unban(id, reason));
    }
  } catch (e) {
    console.error('anti-nuke reverse failed:', e);
  }
  return out;
}

async function punishExecutor(guild, id, reason, s) {
  const member = guild.members.cache.get(id) || (await guild.members.fetch(id).catch(() => null));
  const isBot = !!member?.user.bot;
  const mode = isBot && s.nukePunishment === 'strip' ? 'kick' : s.nukePunishment;
  const done = [];
  try {
    if (mode === 'ban') {
      await guild.members.ban(id, { reason });
      done.push('banned');
    } else if (mode === 'kick') {
      if (member) {
        await member.kick(reason);
        done.push('kicked');
      }
    } else if (member) {
      const roles = member.roles.cache.filter(r => r.id !== guild.id && !r.managed && r.editable);
      if (roles.size) {
        await member.roles.remove(roles, reason);
        done.push(`${roles.size} role(s) removed`);
      }
      await member.timeout(28 * 24 * 60 * 60 * 1000 - 60 * 1000, reason).then(() => done.push('timed out 28d')).catch(() => {});
    }
  } catch (e) {
    console.error('anti-nuke punish failed:', e.message);
  }
  return done;
}

function track(key, id) {
  const now = Date.now();
  const arr = (targets.get(key) || []).filter(e => now - e.t < 5 * 60 * 1000);
  arr.push({ id, t: now });
  targets.set(key, arr);
  return arr;
}

async function guardRate(entry, guild, s, cat) {
  const exec = entry.executorId;
  const key = `${guild.id}:${exec}:${cat.key}`;
  const list = track(key, entry.targetId);
  const pk = `${guild.id}:${exec}`;

  // Already punished: keep undoing whatever they still manage to do, but don't re-punish.
  if (Date.now() - (punished.get(pk) || 0) < 2 * 60 * 1000) {
    await reverse(guild, cat.key, [entry.targetId], 'Oscar: undoing anti-nuke offender');
    return;
  }

  const total = rate.add(`nuke:${key}`, 1, s.nukeWindowSec * 1000);
  if (total <= s.nukeLimit * cat.mult) return;

  punished.set(pk, Date.now());
  rate.reset(`nuke:${key}`);
  await trigger(guild, entry, s, cat.label, cat.key, list);
}

async function trigger(guild, entry, s, label, catKey, list = []) {
  const exec = entry.executorId;
  const reason = `Oscar anti-nuke: ${label}`;
  const actions = await punishExecutor(guild, exec, reason, s);

  const cutoff = Date.now() - Math.max(s.nukeWindowSec * 3000, LOOKBACK_MS);
  const ids = [...new Set(list.filter(e => e.t >= cutoff).map(e => e.id))];
  const undone = catKey ? await reverse(guild, catKey, ids, 'Oscar: undoing anti-nuke offender') : { done: 0, failed: 0 };

  const who = entry.executor ? `${entry.executor} (${exec})` : `<@${exec}> (${exec})`;
  await notify(
    guild,
    embed(
      `Anti-nuke triggered: ${label}`,
      `**Offender:** ${who}\n` +
        `**Punishment:** ${actions.length ? actions.join(', ') : '**FAILED** - move my role above theirs and give me Manage Roles / Ban / Kick / Moderate Members'}\n` +
        (catKey ? `**Reversed:** ${undone.done} item(s)${undone.failed ? `, ${undone.failed} failed` : ''}\n` : '') +
        '_Review the audit log and change your passwords/2FA if this account was compromised._',
      'red'
    )
  );
}

// Unauthorized bots
async function guardBot(entry, guild) {
  const botId = entry.targetId;
  if (!botId || botId === guild.client.user.id) return;
  const kicked = await guild.members.kick(botId, 'Oscar: bot added by an untrusted user').then(() => true).catch(() => false);
  await notify(
    guild,
    embed(
      'Unauthorized bot blocked',
      `**Bot:** <@${botId}> (${botId})\n**Added by:** ${entry.executor ?? entry.executorId}\n**Action:** ${kicked ? 'bot kicked' : '**FAILED to kick** (check my role position / Kick Members)'}\n` +
        'Only the server owner and trusted users (`/safety trust`) can add bots.',
      'red'
    )
  );
}

// Dangerous permission grants
async function guardPerms(entry, guild) {
  const act = entry.action;
  const reason = 'Oscar: dangerous permission grant by an untrusted user';

  if (act === AuditLogEvent.RoleUpdate || act === AuditLogEvent.RoleCreate) {
    const ch = entry.changes?.find(c => c.key === 'permissions');
    if (!ch) return;
    const oldB = act === AuditLogEvent.RoleCreate ? 0n : toBits(ch.old);
    const newB = toBits(ch.new);
    const added = newB & ~oldB & DANGEROUS;
    if (!added) return;
    const role = guild.roles.cache.get(entry.targetId);
    if (!role) return;
    const ok = await role.setPermissions(newB & ~DANGEROUS, reason).then(() => true).catch(() => false);
    await notify(
      guild,
      embed(
        'Dangerous permission grant reverted',
        `**Role:** ${role} (${role.id})\n**Changed by:** ${entry.executor ?? entry.executorId}\n**Tried to grant:** ${permNames(added)}\n**Action:** ${ok ? 'permissions removed again' : '**FAILED** (check my role position)'}`,
        'red'
      )
    );
    return;
  }

  if (act === AuditLogEvent.MemberRoleUpdate) {
    const added = entry.changes?.find(c => c.key === '$add')?.new;
    if (!Array.isArray(added)) return;
    const bad = added.map(r => guild.roles.cache.get(r.id)).filter(r => r && (r.permissions.bitfield & DANGEROUS) !== 0n);
    if (!bad.length) return;
    const member = await guild.members.fetch(entry.targetId).catch(() => null);
    if (!member) return;
    const ok = await member.roles.remove(bad, reason).then(() => true).catch(() => false);
    await notify(
      guild,
      embed(
        'Dangerous role grant reverted',
        `**Member:** ${member} (${member.id})\n**Given by:** ${entry.executor ?? entry.executorId}\n**Roles:** ${bad.map(r => r.name).join(', ')}\n**Action:** ${ok ? 'roles removed again' : '**FAILED** (check my role position)'}\n` +
          'Only the server owner and trusted users (`/safety trust`) can hand out admin-level roles.',
        'red'
      )
    );
  }
}

// Entry point (guildauditlogentrycreate)
async function handleEntry(entry, guild) {
  const s = store.guild(guild.id);
  if (!s.antiNuke && !s.antiBotAdd && !s.antiDangerousPerms) return;

  const exec = entry.executorId;
  if (!exec || isTrusted(guild, exec, s)) return;

  const act = entry.action;

  if (act === AuditLogEvent.BotAdd) {
    if (s.antiBotAdd) await guardBot(entry, guild);
    return;
  }

  if (s.antiDangerousPerms && (act === AuditLogEvent.RoleUpdate || act === AuditLogEvent.RoleCreate || act === AuditLogEvent.MemberRoleUpdate)) {
    await guardPerms(entry, guild);
  }

  if (!s.antiNuke) return;

  if (act === AuditLogEvent.MemberPrune) {
    const pk = `${guild.id}:${exec}`;
    if (Date.now() - (punished.get(pk) || 0) < 2 * 60 * 1000) return;
    punished.set(pk, Date.now());
    await trigger(guild, entry, s, 'Member prune', null);
    return;
  }

  const cat = CATS[act];
  if (cat) await guardRate(entry, guild, s, cat);
}

module.exports = { handleEntry, snapshotChannel, snapshotRole, isTrusted };
