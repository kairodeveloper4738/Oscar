const crypto = require('crypto');
const {
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  PermissionFlagsBits, MessageFlags, EmbedBuilder,
} = require('discord.js');
const store = require('../../utils/store');
const env = require('../../utils/env');
const { embed } = require('../../utils/logger');
const { e, parse } = require('../../utils/emojis');
const { serverName } = require('../../utils/branding');
const data = require('./data');
const ui = require('./ui');
const { lookupIp } = require('./geo');

const DEFAULTS = {
  channelId: null,
  messageId: null,
  roleId: null, // given when verified
  unverifiedRoleId: null, // optional, given on join and removed when verified
  logChannelId: null, // verification log channel (falls back to the normal log channel)
  mode: 'button', // button | captcha | web
  panel: { title: 'Verify to enter', description: null, buttonLabel: 'Verify', buttonEmoji: null, color: '#57f287' },
  altDetection: true,
  ipLookup: false, // country / ISP / VPN check through ip-api.com
  blockVpn: false, // hold people on VPN / proxy / hosting IPs for review
  requireAvatar: false,
  verifyDm: true,
  autoReverify: false, // returning members who were verified before get the role back automatically
  altAction: 'hold', // log | hold | kick | ban
  evasionAction: 'hold', // hold | kick | ban  (shares an IP with a banned account)
  ipDisplay: 'full', // full | masked | hidden
  minAccountDays: 0,
  kickAfterHours: 0, // kick members who never verify (0 = off)
  maxAttempts: 3,
  riskHoldScore: 6, // risk score that sends someone to manual review (0 = off)
};

/** Verification settings for a guild, with defaults filled in. */
function cfg(guildId) {
  const s = store.guild(guildId);
  s.verify ??= {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (s.verify[k] === undefined) s.verify[k] = v && typeof v === 'object' ? { ...v } : v;
  }
  for (const [k, v] of Object.entries(DEFAULTS.panel)) if (s.verify.panel[k] === undefined) s.verify.panel[k] = v;
  return s.verify;
}

const SEV = { allow: 0, hold: 1, kick: 2, ban: 3 };

// ---------------------------------------------------------------- helpers
function maskIp(ip) {
  if (ip.includes(':')) return ip.split(':').slice(0, 2).join(':') + '::*';
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.*.*` : ip;
}
function showIp(c, ip) {
  if (c.ipDisplay === 'hidden') return '`hidden`';
  return `\`${c.ipDisplay === 'masked' ? maskIp(ip) : ip}\``;
}
const levelOf = score => (score >= 6 ? 'High' : score >= 3 ? 'Medium' : 'Low');
const ts = ms => `<t:${Math.floor(ms / 1000)}:R>`;

async function vlog(guild, payload) {
  const c = cfg(guild.id);
  const id = c.logChannelId || store.guild(guild.id).logChannelId;
  if (!id) return null;
  const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  if (!ch || !ch.isTextBased()) return null;
  return ch.send(payload).catch(err => { console.warn(`[verification] could not log: ${err.message}`); return null; });
}

function reviewButtons(userId) {
  const approve = new ButtonBuilder().setCustomId(`oscarv_ok:${userId}`).setLabel('Approve').setStyle(ButtonStyle.Success);
  const kick = new ButtonBuilder().setCustomId(`oscarv_kick:${userId}`).setLabel('Kick').setStyle(ButtonStyle.Secondary);
  const ban = new ButtonBuilder().setCustomId(`oscarv_ban:${userId}`).setLabel('Ban').setStyle(ButtonStyle.Danger);
  for (const [button, name] of [[approve, 'success'], [kick, 'error'], [ban, 'ban']]) {
    const emoji = parse(e(name));
    if (emoji) button.setEmoji(emoji);
  }
  return new ActionRowBuilder().addComponents(approve, kick, ban);
}

// ---------------------------------------------------------------- sessions (web links + captchas)
const sessions = new Map(); // token -> { guildId, userId, exp }
const captchas = new Map(); // guild:user -> { answer, exp, tries }
const locks = new Map(); // guild:user -> until

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of sessions) if (v.exp < now) sessions.delete(k);
  for (const [k, v] of captchas) if (v.exp < now) captchas.delete(k);
  for (const [k, v] of locks) if (v < now) locks.delete(k);
}, 60_000).unref();

function createSession(guildId, userId) {
  for (const [k, v] of sessions) if (v.guildId === guildId && v.userId === userId) sessions.delete(k);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { guildId, userId, exp: Date.now() + 10 * 60_000 });
  return token;
}
function getSession(token) {
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) { sessions.delete(token); return null; }
  return s;
}

// ---------------------------------------------------------------- core: roles + evaluation
async function grant(member, c) {
  try {
    await member.roles.add(c.roleId, 'Oscar: verified');
    if (c.unverifiedRoleId && member.roles.cache.has(c.unverifiedRoleId)) {
      await member.roles.remove(c.unverifiedRoleId, 'Oscar: verified').catch(() => {});
    }
    delete data.guild(member.guild.id).pending[member.id];
    data.save();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Runs every check for one verification attempt and applies the result.
 * ctx = { via: 'button'|'captcha'|'web', ip?, ua? }
 */
async function evaluate(guild, userId, ctx) {
  const c = cfg(guild.id);
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { decision: 'error', message: 'You are not in the server any more.' };

  const g = data.guild(guild.id);
  const u = data.user(guild.id, userId);
  u.tag = member.user.username;
  u.createdAt = member.user.createdTimestamp;
  u.joinedAt = member.joinedTimestamp;

  let score = 0;
  let forced = 'allow';
  const flags = [];
  const add = (text, points, force) => {
    score += points;
    flags.push(text);
    if (force && SEV[force] > SEV[forced]) forced = force;
  };

  // --- account checks
  const ageDays = (Date.now() - member.user.createdTimestamp) / 86400000;
  if (c.minAccountDays > 0 && ageDays < c.minAccountDays) add(`Account is only ${ageDays.toFixed(1)} day(s) old (minimum is ${c.minAccountDays})`, 3, 'hold');
  else if (ageDays < 1) add('Account was created less than a day ago', 3);
  else if (ageDays < 7) add(`Account is only ${Math.floor(ageDays)} day(s) old`, 2);
  else if (ageDays < 30) add(`Account is ${Math.floor(ageDays)} days old`, 1);
  if (!member.user.avatar) add('No profile picture', c.requireAvatar ? 2 : 1, c.requireAvatar ? 'hold' : undefined);

  // --- IP checks (web mode only: this is the only way a bot can ever see an IP)
  let geo = null;
  if (ctx.ip) {
    if (g.blockedIps.includes(ctx.ip)) add('IP address is on the blocked list', 10, 'kick');
    if (c.ipLookup || c.blockVpn) {
      geo = await lookupIp(ctx.ip);
      if (geo?.proxy) add('Connecting through a VPN / proxy', 2, c.blockVpn ? 'hold' : undefined);
      if (geo?.hosting) add('Connecting from a datacenter / hosting IP', 3, c.blockVpn ? 'hold' : undefined);
    }
    data.recordIp(guild.id, userId, ctx.ip, { ua: (ctx.ua || '').slice(0, 200), ...(geo ? { geo } : {}) });
  }

  // --- alt detection
  let linked = new Map();
  if (c.altDetection && Object.keys(u.ips).length) {
    linked = data.sharedWith(guild.id, userId, Object.keys(u.ips));
    if (linked.size) {
      add(`${linked.size} other account(s) have used the same IP address`, Math.min(2 + linked.size, 6), c.altAction === 'log' ? undefined : c.altAction);
      const evaders = [...linked.keys()].filter(id => g.users[id]?.banned);
      if (evaders.length) add(`Shares an IP with ${evaders.length} BANNED account(s): likely ban evasion`, 5, c.evasionAction);
    }
  }

  if (c.riskHoldScore > 0 && score >= c.riskHoldScore && forced === 'allow') {
    forced = 'hold';
    flags.push(`Risk score ${score} reached the review threshold (${c.riskHoldScore})`);
  }

  const decision = forced;
  u.risk = score;
  u.flags = flags;
  u.via = ctx.via;
  u.lastAttempt = Date.now();

  // --- apply
  let failure = null;
  if (decision === 'allow') {
    const r = await grant(member, c);
    if (r.ok) { u.status = 'verified'; u.verifiedAt = Date.now(); }
    else failure = r.error;
  } else if (decision === 'hold') {
    u.status = 'held';
  } else if (decision === 'kick') {
    await member.send(`You could not be verified in **${serverName(guild)}**.`).catch(() => {});
    const ok = await member.kick('Oscar: failed verification checks').then(() => true).catch(() => false);
    u.status = ok ? 'kicked' : 'held';
    if (!ok) failure = 'I could not kick this member (check my role position and Kick Members).';
  } else if (decision === 'ban') {
    const ok = await member.ban({ reason: 'Oscar: failed verification checks' }).then(() => true).catch(() => false);
    u.status = ok ? 'banned' : 'held';
    if (!ok) failure = 'I could not ban this member (check my role position and Ban Members).';
  }
  data.save();

  await logAttempt(guild, member, u, ctx, { decision, score, flags, linked, geo, failure });

  if (decision === 'allow' && !failure && c.verifyDm) {
    member.send(`${e('verified')} You are now verified in **${serverName(guild)}**. Welcome!`).catch(() => {});
  }
  if (decision === 'hold') {
    member.send(`${e('hold')} Your verification in **${serverName(guild)}** needs a quick manual review by staff. You will get access once it is approved.`).catch(() => {});
  }
  return { decision: failure ? 'error' : decision, score, level: levelOf(score), flags, message: failure ? 'I could not finish verifying you. Please tell a staff member.' : undefined };
}

async function logAttempt(guild, member, u, ctx, r) {
  const c = cfg(guild.id);
  const g = data.guild(guild.id);
  const title = {
    allow: r.linked.size ? `${e('flag')} Verified (alt accounts found)` : `${e('verified')} Member verified`,
    hold: `${e('hold')} Verification needs review`,
    kick: `${e('error')} Verification failed: kicked`,
    ban: `${e('ban')} Verification failed: banned`,
  }[r.decision];
  const color = r.decision === 'allow' ? (r.linked.size ? 'orange' : 'green') : r.decision === 'hold' ? 'orange' : 'red';

  const em = embed(title, `${member} (\`${member.id}\`)`, color).setThumbnail(member.user.displayAvatarURL());
  em.addFields(
    { name: `${e('user')} Account`, value: `Created ${ts(member.user.createdTimestamp)}\nJoined ${member.joinedTimestamp ? ts(member.joinedTimestamp) : 'unknown'}`, inline: true },
    { name: `${e('key')} Method`, value: ctx.via === 'web' ? 'Web login' : ctx.via === 'captcha' ? 'Captcha' : 'Button', inline: true },
    { name: `${e('shield')} Risk`, value: `**${levelOf(r.score)}** (${r.score})`, inline: true }
  );
  if (ctx.ip) {
    const place = r.geo ? `\n${[r.geo.city, r.geo.country].filter(Boolean).join(', ')}${r.geo.isp ? ` · ${r.geo.isp}` : ''}` : '';
    const seen = Object.keys(u.ips).length;
    em.addFields({ name: `${e('globe')} IP address`, value: `${showIp(c, ctx.ip)}${place}${seen > 1 ? `\n_${seen} different IPs seen for this user_` : ''}` });
  } else if (ctx.via !== 'web') {
    em.addFields({ name: `${e('globe')} IP address`, value: '_Not available: only **web** verification mode can see IPs._' });
  }
  if (r.flags.length) em.addFields({ name: `${e('warning')} Flags`, value: r.flags.map(f => `• ${f}`).join('\n').slice(0, 1024) });
  if (r.linked.size) {
    const rows = [...r.linked.entries()].slice(0, 8).map(([id, ips]) => {
      const o = g.users[id] || {};
      const st = o.banned ? `${e('ban')} banned` : o.status || 'unknown';
      return `<@${id}> (\`${o.tag || id}\`) · ${st} · ${[...ips].map(ip => showIp(c, ip)).join(', ')}`;
    });
    if (r.linked.size > 8) rows.push(`...and ${r.linked.size - 8} more`);
    em.addFields({ name: `${e('users')} Possible alts`, value: rows.join('\n').slice(0, 1024) });
  }
  if (r.failure) em.addFields({ name: `${e('error')} Problem`, value: r.failure });
  em.addFields({
    name: 'Result',
    value: { allow: 'Verified, role given.', hold: 'Held for manual review. Use the buttons below.', kick: 'Kicked.', ban: 'Banned.' }[r.decision],
  });

  const payload = { embeds: [em] };
  if (r.decision === 'hold') payload.components = [reviewButtons(member.id)];
  await vlog(guild, payload);
}

// ---------------------------------------------------------------- staff actions
async function approve(guild, userId, by) {
  const c = cfg(guild.id);
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { ok: false, error: 'That user is not in the server.' };
  const r = await grant(member, c);
  if (!r.ok) return { ok: false, error: `Could not give the role: ${r.error}` };
  const u = data.user(guild.id, userId);
  u.status = 'verified';
  u.verifiedAt = Date.now();
  u.approvedBy = by.id;
  data.save();
  if (c.verifyDm) member.send(`${e('verified')} You are now verified in **${serverName(guild)}**. Welcome!`).catch(() => {});
  vlog(guild, { embeds: [embed(`${e('success')} Manually approved`, `${member} was approved by ${by}.`, 'green')] });
  return { ok: true };
}

async function reject(guild, userId, by, action) {
  const u = data.user(guild.id, userId);
  const member = await guild.members.fetch(userId).catch(() => null);
  if (action === 'ban') {
    const ok = await guild.members.ban(userId, { reason: `Oscar: verification rejected by ${by.tag}` }).then(() => true).catch(() => false);
    if (!ok) return { ok: false, error: 'I could not ban them (check my role position and Ban Members).' };
    u.status = 'banned';
    u.banned = true;
  } else if (action === 'kick') {
    if (!member) return { ok: false, error: 'That user is not in the server.' };
    await member.send(`Your verification in **${serverName(guild)}** was rejected.`).catch(() => {});
    const ok = await member.kick(`Oscar: verification rejected by ${by.tag}`).then(() => true).catch(() => false);
    if (!ok) return { ok: false, error: 'I could not kick them (check my role position and Kick Members).' };
    u.status = 'kicked';
  } else {
    u.status = 'denied'; // stays in the server, unverified, cannot retry until approved
  }
  data.save();
  vlog(guild, { embeds: [embed(`${e('error')} Verification rejected`, `<@${userId}> -> **${action}** by ${by}.`, 'red')] });
  return { ok: true };
}

async function unverify(guild, userId) {
  const c = cfg(guild.id);
  const member = await guild.members.fetch(userId).catch(() => null);
  const u = data.user(guild.id, userId);
  u.status = 'unverified';
  delete u.verifiedAt;
  if (member) {
    if (c.roleId) await member.roles.remove(c.roleId, 'Oscar: unverified').catch(() => {});
    if (c.unverifiedRoleId) await member.roles.add(c.unverifiedRoleId, 'Oscar: unverified').catch(() => {});
    data.guild(guild.id).pending[userId] = Date.now();
  }
  data.save();
  return !!member;
}

// ---------------------------------------------------------------- panel
async function postPanel(guild) {
  const c = cfg(guild.id);
  const ch = c.channelId && (guild.channels.cache.get(c.channelId) || (await guild.channels.fetch(c.channelId).catch(() => null)));
  if (!ch || !ch.isTextBased()) throw new Error('The verification channel no longer exists.');
  const payload = ui.buildPanel(guild, c);
  if (c.messageId) {
    const old = await ch.messages.fetch(c.messageId).catch(() => null);
    if (old) { await old.edit(payload); return old; }
  }
  const msg = await ch.send(payload);
  c.messageId = msg.id;
  store.save();
  return msg;
}

// ---------------------------------------------------------------- member lifecycle
async function onJoin(member) {
  const c = cfg(member.guild.id);
  if (!c.roleId || member.user.bot) return;
  const u = data.user(member.guild.id, member.id);
  u.tag = member.user.username;
  u.createdAt = member.user.createdTimestamp;
  u.joinedAt = member.joinedTimestamp;

  if (c.autoReverify && u.status === 'verified' && !u.banned) {
    const r = await grant(member, c);
    if (r.ok) {
      vlog(member.guild, { embeds: [embed(`${e('verified')} Returning member re-verified`, `${member} was verified before and got the role back automatically.`, 'green')] });
      return;
    }
  }
  if (u.status !== 'denied') u.status = 'unverified';
  data.guild(member.guild.id).pending[member.id] = Date.now();
  data.save();
  if (c.unverifiedRoleId) member.roles.add(c.unverifiedRoleId, 'Oscar: awaiting verification').catch(() => {});
}

function onLeave(member) {
  const g = data.guild(member.guild.id);
  if (g.pending[member.id]) { delete g.pending[member.id]; data.save(); }
}

function onBan(guildId, userId, banned) {
  const g = data.guild(guildId);
  const u = g.users[userId];
  if (!u) return;
  u.banned = banned;
  if (banned) u.status = 'banned';
  else u.wasBanned = true;
  data.save();
}

/** Kick members who never verify (kickAfterHours). Runs every few minutes. */
async function sweep(client) {
  for (const guild of client.guilds.cache.values()) {
    const c = cfg(guild.id);
    if (!c.roleId || !c.kickAfterHours) continue;
    const g = data.guild(guild.id);
    for (const [uid, since] of Object.entries(g.pending)) {
      if (Date.now() - since < c.kickAfterHours * 3600_000) continue;
      const member = await guild.members.fetch(uid).catch(() => null);
      if (!member) { delete g.pending[uid]; continue; }
      if (member.roles.cache.has(c.roleId) || member.permissions.has(PermissionFlagsBits.Administrator) || member.id === guild.ownerId) { delete g.pending[uid]; continue; }
      if (data.user(guild.id, uid).status === 'held') continue; // waiting for staff, not their fault
      await member.send(`You were removed from **${serverName(guild)}** because you did not verify in time. You can rejoin and verify any time.`).catch(() => {});
      const ok = await member.kick('Oscar: did not verify in time').then(() => true).catch(() => false);
      delete g.pending[uid];
      if (ok) {
        data.user(guild.id, uid).status = 'kicked';
        vlog(guild, { embeds: [embed(`${e('timeout')} Unverified member kicked`, `${member} did not verify within ${c.kickAfterHours} hour(s).`, 'grey')] });
      }
    }
  }
  data.save();
}

// ---------------------------------------------------------------- interactions
const say = (i, content) => (i.deferred || i.replied ? i.editReply({ content }) : i.reply({ content, flags: MessageFlags.Ephemeral }));

function newChallenge() {
  if (Math.random() < 0.5) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[crypto.randomInt(chars.length)];
    return { label: `Type this code: ${code}`, answer: code.toLowerCase() };
  }
  const a = crypto.randomInt(6, 30);
  const b = crypto.randomInt(2, 12);
  return Math.random() < 0.5
    ? { label: `What is ${a} + ${b}?`, answer: String(a + b) }
    : { label: `What is ${a} - ${b}?`, answer: String(a - b) };
}

function resultMessage(r) {
  if (r.decision === 'allow') return `${e('verified')} **You are verified!** You now have access to the server.`;
  if (r.decision === 'hold') return `${e('hold')} **Almost there.** Your verification needs a quick manual review by staff. You will get access once it is approved.`;
  if (r.decision === 'error') return `${e('error')} ${r.message}`;
  return `${e('error')} Verification failed.`;
}

async function startFlow(i) {
  const c = cfg(i.guild.id);
  const key = `${i.guild.id}:${i.user.id}`;
  const role = c.roleId && i.guild.roles.cache.get(c.roleId);
  if (!role) return say(i, `${e('error')} Verification is not set up properly yet. Please tell staff.`);
  if (i.member.roles.cache.has(c.roleId)) return say(i, `${e('success')} You are already verified.`);

  const u = data.user(i.guild.id, i.user.id);
  if (u.status === 'held') return say(i, `${e('hold')} Your verification is waiting for a staff review. Please be patient.`);
  if (u.status === 'denied') return say(i, `${e('error')} Your verification was rejected by staff.`);
  if ((locks.get(key) || 0) > Date.now()) return say(i, `${e('timeout')} Too many wrong tries. Please wait a few minutes and try again.`);

  if (c.mode === 'captcha') {
    const ch = newChallenge();
    captchas.set(key, { answer: ch.answer, exp: Date.now() + 3 * 60_000, tries: 0 });
    const modal = new ModalBuilder().setCustomId('oscarv_modal').setTitle('Human check').addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('answer').setLabel(ch.label.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12)
      )
    );
    return i.showModal(modal);
  }

  if (c.mode === 'web') {
    if (!env.clientSecret || !env.webUrl) {
      vlog(i.guild, { embeds: [embed(`${e('warning')} Web verification is not configured`, 'A member tried to verify but `CLIENT_SECRET` or `WEB_URL` is missing in the bot\'s `.env`. See the README, or switch with `/verification mode`.', 'red')] });
      return say(i, `${e('error')} Web verification is not available right now. Please tell staff.`);
    }
    const token = createSession(i.guild.id, i.user.id);
    const openPage = new ButtonBuilder()
      .setLabel('Open verification page')
      .setStyle(ButtonStyle.Link)
      .setURL(`${env.webUrl}/verify/${token}`);
    const globeEmoji = parse(e('globe'));
    if (globeEmoji) openPage.setEmoji(globeEmoji);
    const row = new ActionRowBuilder().addComponents(openPage);
    return i.reply({
      content: `${e('lock')} Open the page below and sign in with Discord to finish. The link is only for you, works once and expires in 10 minutes.`,
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
  }

  // button mode
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const r = await evaluate(i.guild, i.user.id, { via: 'button' });
  return i.editReply({ content: resultMessage(r) });
}

async function handleModal(i) {
  const c = cfg(i.guild.id);
  const key = `${i.guild.id}:${i.user.id}`;
  const ch = captchas.get(key);
  if (!ch || ch.exp < Date.now()) return say(i, `${e('timeout')} That check expired. Press **Verify** again.`);
  const given = i.fields.getTextInputValue('answer').trim().toLowerCase();
  if (given !== ch.answer) {
    ch.tries++;
    if (ch.tries >= c.maxAttempts) {
      captchas.delete(key);
      locks.set(key, Date.now() + 5 * 60_000);
      vlog(i.guild, { embeds: [embed(`${e('captcha')} Captcha failed`, `${i.user} failed the human check ${c.maxAttempts} times and is locked out for 5 minutes.`, 'orange')] });
      return say(i, `${e('error')} Wrong answer. Too many tries, please wait 5 minutes.`);
    }
    captchas.delete(key); // new challenge each time
    return say(i, `${e('error')} Wrong answer (${ch.tries}/${c.maxAttempts}). Press **Verify** to get a new check.`);
  }
  captchas.delete(key);
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const r = await evaluate(i.guild, i.user.id, { via: 'captcha' });
  return i.editReply({ content: resultMessage(r) });
}

const REVIEW_PERMS = {
  ok: PermissionFlagsBits.ManageRoles,
  kick: PermissionFlagsBits.KickMembers,
  ban: PermissionFlagsBits.BanMembers,
};

async function handleReview(i) {
  const [, action, userId] = /^oscarv_(ok|kick|ban):(\d+)$/.exec(i.customId) || [];
  if (!action) return;
  if (!i.memberPermissions.has(REVIEW_PERMS[action]) && !i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
    return say(i, 'You do not have permission to do that.');
  }
  await i.deferUpdate();
  const r = action === 'ok' ? await approve(i.guild, userId, i.user) : await reject(i.guild, userId, i.user, action);
  if (!r.ok) return i.followUp({ content: r.error, flags: MessageFlags.Ephemeral });
  const label = { ok: 'Approved', kick: 'Kicked', ban: 'Banned' }[action];
  const em = EmbedBuilder.from(i.message.embeds[0]).setColor(action === 'ok' ? 0x57f287 : 0xed4245);
  em.addFields({ name: 'Handled', value: `${label} by ${i.user}` });
  return i.editReply({ embeds: [em], components: [] });
}

/** Returns true if the interaction belonged to verification. */
async function handleInteraction(i) {
  if (!i.guild) return false;
  if (i.isModalSubmit() && i.customId === 'oscarv_modal') { await handleModal(i); return true; }
  if (!i.isButton() || !i.customId.startsWith('oscarv_')) return false;
  if (i.customId === ui.START_ID) await startFlow(i);
  else if (i.customId === ui.INFO_ID) await i.reply(ui.buildInfo(i.guild, cfg(i.guild.id)));
  else await handleReview(i);
  return true;
}

// ---------------------------------------------------------------- web callback entry point
/** Called by web.js after the visitor logged in with Discord. */
async function completeWeb(token, discordUser, ip, ua, client) {
  const s = getSession(token);
  if (!s) return { decision: 'error', message: 'This link expired or was already used. Go back to Discord and press Verify again.' };
  sessions.delete(token); // one use only
  const guild = client.guilds.cache.get(s.guildId);
  if (!guild) return { decision: 'error', message: 'The server could not be found.' };

  if (discordUser.id !== s.userId) {
    vlog(guild, {
      embeds: [embed(`${e('flag')} Verification login mismatch`, `<@${s.userId}> pressed Verify, but the web login was done with **${discordUser.username}** (\`${discordUser.id}\`).\n**IP:** ${showIp(cfg(guild.id), ip)}\nThis can mean one person controls both accounts.`, 'red')],
    });
    return { decision: 'error', message: 'You signed in with a different Discord account than the one that pressed Verify. Log in to the right account in your browser and try again.' };
  }
  const r = await evaluate(guild, s.userId, { via: 'web', ip, ua });
  r.guildName = serverName(guild);
  return r;
}

module.exports = {
  cfg, DEFAULTS, data, postPanel, evaluate, approve, reject, unverify, onJoin, onLeave, onBan, sweep,
  handleInteraction, completeWeb, getSession, showIp, maskIp, levelOf, vlog,
};
