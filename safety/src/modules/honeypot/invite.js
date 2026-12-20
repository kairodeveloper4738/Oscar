'use strict';

// Honeypot invite link
//
// A member who is kicked, softbanned or temporarily banned can be sent a link
// to come back. Staff either paste a link (Oscar checks it and says whether it
// is permanent or temporary) or let Oscar create one with the expiry they pick.
// Links Oscar created are renewed automatically when they stop working.

const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const store = require('../../utils/store');

const CODE_RE = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})|^([A-Za-z0-9-]{2,32})$/i;
const MAX_HOURS = 24 * 365;

function parseCode(input) {
  const m = CODE_RE.exec(String(input ?? '').trim());
  return m ? (m[1] || m[2]) : null;
}

/** Looks an invite up. Returns { valid:false } or the facts staff care about. */
async function inspect(guild, code, now = Date.now()) {
  let invite = null;
  let fromGuild = false;

  try {
    invite = await guild.invites.fetch({ code, force: true });
    fromGuild = !!invite;
  } catch { /* no Manage Server, or not one of ours: try the public lookup */ }

  if (!invite) {
    try { invite = await guild.client.fetchInvite(code); } catch { return { valid: false }; }
  }

  if (!invite) return { valid: false };

  const guildId = invite.guild?.id ?? (fromGuild ? guild.id : null);
  const expiresAt = invite.expiresTimestamp ?? null;
  const maxUses = invite.maxUses ?? 0;
  const uses = invite.uses ?? null;

  return {
    valid: true,
    code: invite.code ?? code,
    sameGuild: guildId === guild.id,
    expiresAt,
    maxUses,
    uses,
    expired: !!expiresAt && expiresAt <= now,
    exhausted: maxUses > 0 && uses !== null && uses >= maxUses
  };
}

/** One sentence that says plainly whether the link is permanent or temporary. */
function describe(info) {
  const stamp = info.expiresAt ? Math.floor(info.expiresAt / 1000) : null;
  const life = stamp
    ? `**Temporary link.** It expires <t:${stamp}:R> (<t:${stamp}:f>).`
    : '**Permanent link.** It never expires.';
  const uses = info.maxUses ? `Limited to **${info.maxUses}** use${info.maxUses === 1 ? '' : 's'}.` : 'Unlimited uses.';
  return `${life} ${uses}`;
}

function pickChannel(guild, preferredId) {
  const me = guild.members.me;
  const kinds = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildForum];
  const canInvite = c => c && kinds.includes(c.type) && c.permissionsFor?.(me)?.has(P.CreateInstantInvite);
  const everyoneSees = c => c.permissionsFor?.(guild.roles.everyone)?.has(P.ViewChannel);

  const preferred = preferredId ? guild.channels.cache.get(preferredId) : null;
  if (canInvite(preferred)) return preferred;

  return [guild.rulesChannel, guild.systemChannel, ...guild.channels.cache.values()]
    .find(c => canInvite(c) && everyoneSees(c)) ?? null;
}

/** Creates an invite and saves it as the honeypot invite. */
async function create(guild, { hours = 0, maxUses = 0, channelId = null, userId = null } = {}) {
  const channel = pickChannel(guild, channelId ?? store.guild(guild.id).honeypotInviteChannelId);
  if (!channel) {
    return { ok: false, text: 'I could not find a channel where I can create invites. Give me the Create Invite permission, or paste an existing link instead.' };
  }

  const invite = await channel.createInvite({
    maxAge: Math.round(hours * 3600),
    maxUses,
    unique: hours > 0 || maxUses > 0,
    reason: 'Honeypot invite'
  });

  const info = {
    code: invite.code,
    url: `https://discord.gg/${invite.code}`,
    createdByOscar: true,
    channelId: channel.id,
    ageHours: hours,
    maxUses,
    expiresAt: invite.expiresTimestamp ?? (hours ? Date.now() + hours * 3600000 : null),
    setBy: userId,
    setAt: Date.now()
  };

  store.guild(guild.id).honeypotInvite = info;
  store.save();
  return { ok: true, info };
}

/** What a member of staff gets back after setting or clearing the link. */
function afterSave(info, s) {
  const lines = [`Saved ${info.url}`, describe(info), info.setBy ? `Set by <@${info.setBy}>.` : null];

  if (info.expiresAt || info.maxUses) {
    lines.push(info.createdByOscar
      ? 'Oscar will create a new link automatically when this one stops working.'
      : 'Oscar cannot renew a link you pasted. After it stops working, removed members get no link. Use a permanent link, or leave the link empty and let Oscar create one.');
  }

  const sends = s.honeypotAction === 'kick' || s.honeypotAction === 'softban' || (s.honeypotAction === 'ban' && s.honeypotBanDays > 0);
  lines.push(sends
    ? 'It is sent in the DM warning.'
    : 'It is only sent when the action is Kick, Softban or a temporary Ban. The current action does not send it yet.');

  return lines.filter(Boolean).join('\n');
}

/**
 * Set the honeypot invite from a pasted link, or create one.
 * { link, hours, maxUses, clear } - returns { ok, text }.
 */
async function apply(guild, user, { link = '', hours = 0, maxUses = 0, clear = false } = {}) {
  const s = store.guild(guild.id);

  if (clear) {
    s.honeypotInvite = null;
    store.save();
    return { ok: true, text: 'The honeypot invite was removed. No link will be sent.' };
  }

  if (String(link).trim()) {
    const code = parseCode(link);
    if (!code) return { ok: false, text: 'That does not look like a Discord invite link. Use something like https://discord.gg/abc123.' };

    const info = await inspect(guild, code);
    if (!info.valid) return { ok: false, text: 'That invite does not exist or has already expired.' };
    if (!info.sameGuild) return { ok: false, text: 'That invite is for a different server.' };
    if (info.expired || info.exhausted) return { ok: false, text: 'That invite has already expired or run out of uses.' };

    const saved = {
      code: info.code, url: `https://discord.gg/${info.code}`, createdByOscar: false, channelId: null,
      ageHours: 0, maxUses: info.maxUses, expiresAt: info.expiresAt, setBy: user.id, setAt: Date.now()
    };
    s.honeypotInvite = saved;
    store.save();
    return { ok: true, saved, text: afterSave(saved, s) };
  }

  const made = await create(guild, { hours, maxUses, userId: user.id });
  if (!made.ok) return made;
  return { ok: true, saved: made.info, text: afterSave(made.info, s) };
}

/**
 * The link to put in a DM right now, or the reason there is none.
 * Returns { url, expiresAt, renewed } | { problem } | null (no invite set).
 */
async function forDm(guild) {
  const s = store.guild(guild.id);
  const saved = s.honeypotInvite;
  if (!saved?.code) return null;

  const info = await inspect(guild, saved.code);
  if (info.valid && !info.expired && !info.exhausted) return { url: saved.url, expiresAt: info.expiresAt };

  if (saved.createdByOscar) {
    const made = await create(guild, { hours: saved.ageHours, maxUses: saved.maxUses, channelId: saved.channelId, userId: saved.setBy }).catch(() => null);
    if (made?.ok) return { url: made.info.url, expiresAt: made.info.expiresAt, renewed: true };
  }

  return { problem: 'the saved invite no longer works' };
}

module.exports = { parseCode, inspect, describe, create, apply, forDm, pickChannel, MAX_HOURS };
