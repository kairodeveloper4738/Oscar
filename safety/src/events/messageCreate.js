const { PermissionFlagsBits } = require('discord.js');
const store = require('../utils/store');
const { embed, sendLog } = require('../utils/logger');
const { fmtSeconds } = require('../utils/text');
const honeypot = require('../modules/honeypot');
const antispam = require('../modules/antispam');

const INVITE = /(discord\.gg|discord(?:app)?\.com\/invite|discord\.me|discord\.io)\/[\w-]+/i;
const SCAM = /(free\s*nitro|nitro\s*gift|discord\s*nitro\s*for\s*free|steam\s*gift|claim\s*your\s*(gift|prize|reward)|you\s*(have\s*)?won\s*a\s*(gift|prize))/i;
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>]+/gi;

function hostOf(raw) {
  try {
    return new URL(raw.startsWith('www.') ? 'http://' + raw : raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function hasBlockedLink(content, s) {
  const matches = content.match(URL_RE);
  if (!matches) return false;
  return matches.some(u => {
    if (antispam.isGifUrl(u)) return false; // GIF links are handled by the GIF rate limit instead
    const host = hostOf(u);
    if (!host) return true;
    return !s.whitelistedDomains.some(d => host === d || host.endsWith('.' + d));
  });
}

module.exports = {
  name: 'messageCreate',
  async execute(message) {
    if (!message.guild || message.author.bot || message.system || message.webhookId) return;

    // Honeypot channels are handled separately and apply to everyone (staff included)
    if (await honeypot.handleMessage(message)) return;

    const s = store.guild(message.guild.id);
    if (!s.protection) return;

    const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
    if (!member) return;

    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return;
    if (s.exemptRoleIds.some(r => member.roles.cache.has(r))) return;
    if (s.exemptChannelIds.includes(message.channel.id)) return;

    const content = message.content || '';
    // per-channel allowances from /safety channelallow (threads use their parent channel)
    const baseId = message.channel.isThread?.() ? message.channel.parentId : message.channel.id;
    if (s.enforceChannelIds.length && !s.enforceChannelIds.includes(baseId)) return;
    const allow = s.channelAllow[baseId] || [];
    let v = null;

    if (s.antiInvite && !allow.includes('invites') && INVITE.test(content)) v = { type: 'Invite link', timeoutMs: 0 };
    else if (s.antiScam && SCAM.test(content)) v = { type: 'Scam pattern', timeoutMs: s.timeoutMinutes * 60 * 1000 };
    else if (s.antiLink && !allow.includes('links') && hasBlockedLink(content, s)) v = { type: 'Link', timeoutMs: 0 };
    else v = antispam.check(message, s, allow);

    if (!v) return;

    // 1) delete
    if (v.purge) {
      const recent = await message.channel.messages.fetch({ limit: 50 }).catch(() => null);
      if (recent) {
        const mine = recent.filter(m => m.author.id === message.author.id && Date.now() - m.createdTimestamp < 60000);
        await message.channel.bulkDelete(mine, true).catch(() => {});
      }
    } else if (v.deleteRefs?.length) {
      for (const ref of v.deleteRefs) {
        const ch = message.guild.channels.cache.get(ref.channelId);
        if (ch) ch.messages.delete(ref.id).catch(() => {});
      }
    } else {
      await message.delete().catch(() => {});
    }

    // 2) timeout
    let timedOut = false;
    if (v.timeoutMs > 0) {
      timedOut = await member
        .timeout(v.timeoutMs, `Oscar: ${v.type}`)
        .then(() => true)
        .catch(() => false);
    }
    const timeoutText = fmtSeconds(Math.round(v.timeoutMs / 1000));

    // 3) short notice in channel (auto-deletes)
    const notice = await message.channel
      .send(`${message.author}, your message was removed (**${v.type}**).${timedOut ? ` You were timed out for ${timeoutText}.` : ''}`)
      .catch(() => null);
    if (notice) setTimeout(() => notice.delete().catch(() => {}), 5000);

    // 4) log
    sendLog(
      message.guild,
      embed(
        `Auto-mod: ${v.type}`,
        `**User:** ${message.author} (${message.author.id})\n**Channel:** ${message.channel}\n` +
          (v.detail ? `**Why:** ${v.detail}\n` : '') +
          `**Action:** message removed${timedOut ? `, timed out ${timeoutText}` : ''}\n**Content:** ${content.slice(0, 900) || '*empty*'}`,
        'orange'
      )
    );
  },
};
