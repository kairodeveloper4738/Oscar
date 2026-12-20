const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('../../utils/store');
const { embed, sendLog } = require('../../utils/logger');

const joins = new Map(); // guildId -> [{ t, id }]
const raids = new Map(); // guildId -> { until, timer, pausedInvites, autoLocked }

function isRaid(guildId) {
  const r = raids.get(guildId);
  return !!r && r.until > Date.now();
}

async function actOnJoiner(member, s, reason) {
  try {
    if (s.raidAction === 'ban') await member.ban({ reason });
    else if (s.raidAction === 'kick') await member.kick(reason);
    else await member.timeout(s.raidTimeoutMinutes * 60 * 1000, reason);
    return true;
  } catch {
    return false;
  }
}

const ACTION_TEXT = { timeout: 'timed out', kick: 'kicked', ban: 'banned' };

async function startRaid(guild, why, manual = false) {
  const s = store.guild(guild.id);
  const old = raids.get(guild.id);
  if (old) clearTimeout(old.timer);

  const ms = s.raidModeMinutes * 60 * 1000;
  const state = {
    until: Date.now() + ms,
    pausedInvites: old?.pausedInvites || false,
    autoLocked: old?.autoLocked || false,
  };
  state.timer = setTimeout(() => stopRaid(guild, 'Raid mode timer ended'), ms);
  raids.set(guild.id, state);

  const extra = [];
  if (s.raidPauseInvites && !guild.features.includes('INVITES_DISABLED')) {
    const ok = await guild.disableInvites(true).then(() => true).catch(() => false);
    if (ok) {
      state.pausedInvites = true;
      extra.push('Invites paused');
    }
  }
  if (s.raidAutoLockdown && !s.lockdownSaved) {
    const r = await lockdown(guild, 'Oscar: raid mode');
    if (r) {
      state.autoLocked = true;
      extra.push(`${r.locked} channel(s) locked`);
    }
  }

  sendLog(
    guild,
    embed(
      manual ? 'Raid mode enabled' : 'Raid mode activated',
      `${why}\nNew joiners will be **${ACTION_TEXT[s.raidAction]}** for the next ${s.raidModeMinutes} minute(s).` +
        (extra.length ? `\n${extra.join(' • ')}` : ''),
      'red'
    )
  );
}

async function stopRaid(guild, why) {
  const state = raids.get(guild.id);
  if (!state) return false;
  clearTimeout(state.timer);
  raids.delete(guild.id);
  joins.delete(guild.id);

  const extra = [];
  if (state.pausedInvites) {
    const ok = await guild.disableInvites(false).then(() => true).catch(() => false);
    if (ok) extra.push('Invites resumed');
  }
  if (state.autoLocked) {
    const r = await unlock(guild, 'Oscar: raid mode ended');
    if (r) extra.push(`${r.restored} channel(s) unlocked`);
  }
  sendLog(guild, embed('Raid mode ended', `${why}${extra.length ? `\n${extra.join(' • ')}` : ''}`, 'green'));
  return true;
}

// Called for every human join (after the account-age check).
async function trackJoin(member) {
  if (member.user.bot) return;
  const guild = member.guild;
  const s = store.guild(guild.id);
  if (!s.protection || !s.antiRaid) return;

  const now = Date.now();
  const arr = (joins.get(guild.id) || []).filter(j => now - j.t < s.raidWindowSec * 1000);
  arr.push({ t: now, id: member.id });
  joins.set(guild.id, arr);

  if (isRaid(guild.id)) {
    const ok = await actOnJoiner(member, s, 'Oscar: raid mode');
    sendLog(
      guild,
      embed(`Raid mode: joiner ${ok ? ACTION_TEXT[s.raidAction] : 'NOT handled (check my permissions)'}`, `${member.user} (${member.id})`, 'orange')
    );
    return;
  }

  if (arr.length >= s.raidJoins) {
    await startRaid(guild, `${arr.length} members joined within ${s.raidWindowSec}s.`);
    for (const j of arr) {
      const m = guild.members.cache.get(j.id) || (await guild.members.fetch(j.id).catch(() => null));
      if (m) await actOnJoiner(m, s, 'Oscar: raid mode');
    }
  }
}

// Lockdown
const LOCKABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

async function lockdown(guild, reason = 'Oscar: lockdown') {
  const s = store.guild(guild.id);
  if (s.lockdownSaved) return null; // already locked
  const everyone = guild.roles.everyone;
  const saved = {};
  let failed = 0;

  for (const ch of guild.channels.cache.values()) {
    if (!LOCKABLE.includes(ch.type)) continue;
    const ow = ch.permissionOverwrites.cache.get(everyone.id);
    const prev = ow?.deny.has(PermissionFlagsBits.SendMessages) ? 'deny' : ow?.allow.has(PermissionFlagsBits.SendMessages) ? 'allow' : 'none';
    if (prev === 'deny') continue; // already locked, leave it alone on unlock too
    try {
      await ch.permissionOverwrites.edit(everyone, { SendMessages: false }, { reason });
      saved[ch.id] = prev;
    } catch {
      failed++;
    }
  }
  s.lockdownSaved = saved;
  store.save();
  return { locked: Object.keys(saved).length, failed };
}

async function unlock(guild, reason = 'Oscar: lockdown ended') {
  const s = store.guild(guild.id);
  if (!s.lockdownSaved) return null;
  const everyone = guild.roles.everyone;
  let restored = 0;
  let failed = 0;

  for (const [id, prev] of Object.entries(s.lockdownSaved)) {
    const ch = guild.channels.cache.get(id);
    if (!ch) continue;
    try {
      await ch.permissionOverwrites.edit(everyone, { SendMessages: prev === 'allow' ? true : null }, { reason });
      restored++;
    } catch {
      failed++;
    }
  }
  s.lockdownSaved = null;
  store.save();
  return { restored, failed };
}

module.exports = { isRaid, startRaid, stopRaid, trackJoin, lockdown, unlock };
