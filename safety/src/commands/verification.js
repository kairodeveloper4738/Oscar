const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const store = require('../utils/store');
const env = require('../utils/env');
const { embed } = require('../utils/logger');
const { e } = require('../utils/emojis');
const v = require('../modules/verification');

const TOGGLES = {
  altDetection: 'Alt detection (accounts sharing an IP)',
  ipLookup: 'IP lookup: country / ISP / VPN flag (uses ip-api.com)',
  blockVpn: 'Hold VPN / proxy / datacenter IPs for review',
  requireAvatar: 'Hold members with no profile picture',
  verifyDm: 'DM members when they get verified',
  autoReverify: 'Re-verify returning members automatically',
};
const SETTINGS = {
  minAccountDays: 'Minimum account age in days, younger = review (0 = off)',
  kickAfterHours: 'Kick members who do not verify within X hours (0 = off)',
  maxAttempts: 'Captcha: wrong answers allowed before a 5 min lockout',
  riskHoldScore: 'Risk score that sends someone to manual review (0 = off)',
};
const choices = o => Object.entries(o).map(([value, name]) => ({ name: name.slice(0, 100), value }));
const userOpt = s => s.addUserOption(o => o.setName('user').setDescription('Member').setRequired(true));

const builder = new SlashCommandBuilder()
  .setName('verification')
  .setDescription('Set up and manage member verification')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(s =>
    s.setName('setup').setDescription('Choose the verification channel and role, and post the verify panel')
      .addChannelOption(o => o.setName('channel').setDescription('Channel where the verify panel goes').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role members get when verified').setRequired(true))
      .addChannelOption(o => o.setName('logs').setDescription('Verification logs channel (IPs, alts, reviews)').addChannelTypes(ChannelType.GuildText))
      .addRoleOption(o => o.setName('unverified_role').setDescription('Optional role given on join and removed when verified'))
      .addStringOption(o => o.setName('mode').setDescription('How members verify').addChoices(
        { name: 'Web login: tracks IP + detects alts (needs setup)', value: 'web' },
        { name: 'Captcha: code / math question', value: 'captcha' },
        { name: 'Button: one click', value: 'button' }
      )))
  .addSubcommand(s =>
    s.setName('logchannel').setDescription('Set the verification logs channel (IPs, alts, manual reviews)')
      .addChannelOption(o => o.setName('channel').setDescription('Logs channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand(s =>
    s.setName('mode').setDescription('Change how members verify')
      .addStringOption(o => o.setName('type').setDescription('Mode').setRequired(true).addChoices(
        { name: 'Web login (IP tracking + alt detection)', value: 'web' },
        { name: 'Captcha', value: 'captcha' },
        { name: 'Button', value: 'button' })))
  .addSubcommand(s =>
    s.setName('customize').setDescription('Change how the verify panel looks')
      .addStringOption(o => o.setName('title').setDescription('Panel title').setMaxLength(100))
      .addStringOption(o => o.setName('description').setDescription('Panel text ({server} = server name, "reset" = default)').setMaxLength(1000))
      .addStringOption(o => o.setName('button_label').setDescription('Text on the verify button').setMaxLength(40))
      .addStringOption(o => o.setName('button_emoji').setDescription('Unicode emoji for the button; use reset for Oscar’s default app emoji'))
      .addStringOption(o => o.setName('color').setDescription('Panel color as hex, e.g. #57f287')))
  .addSubcommand(s => s.setName('panel').setDescription('Post / refresh the verify panel'))
  .addSubcommand(s =>
    s.setName('toggle').setDescription('Turn a verification check on or off')
      .addStringOption(o => o.setName('feature').setDescription('Feature').setRequired(true).addChoices(...choices(TOGGLES)))
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))
  .addSubcommand(s =>
    s.setName('set').setDescription('Change a verification number')
      .addStringOption(o => o.setName('setting').setDescription('Setting').setRequired(true).addChoices(...choices(SETTINGS)))
      .addIntegerOption(o => o.setName('value').setDescription('New value').setMinValue(0).setMaxValue(10000).setRequired(true)))
  .addSubcommand(s =>
    s.setName('altaction').setDescription('What happens when a member shares an IP with another account')
      .addStringOption(o => o.setName('type').setDescription('Action').setRequired(true).addChoices(
        { name: 'Only log it (still verified)', value: 'log' },
        { name: 'Hold for staff review', value: 'hold' },
        { name: 'Kick', value: 'kick' },
        { name: 'Ban', value: 'ban' })))
  .addSubcommand(s =>
    s.setName('evasionaction').setDescription('What happens when a member shares an IP with a BANNED account')
      .addStringOption(o => o.setName('type').setDescription('Action').setRequired(true).addChoices(
        { name: 'Hold for staff review', value: 'hold' },
        { name: 'Kick', value: 'kick' },
        { name: 'Ban', value: 'ban' })))
  .addSubcommand(s =>
    s.setName('ipdisplay').setDescription('How IPs are shown in logs and lookups')
      .addStringOption(o => o.setName('type').setDescription('Display').setRequired(true).addChoices(
        { name: 'Full IP', value: 'full' },
        { name: 'Masked (1.2.*.*)', value: 'masked' },
        { name: 'Hidden', value: 'hidden' })))
  .addSubcommand(s => s.setName('status').setDescription('Show verification settings and numbers'))
  .addSubcommand(s => userOpt(s.setName('lookup').setDescription('Show a member\'s verification record, IPs and linked accounts')))
  .addSubcommand(s => userOpt(s.setName('alts').setDescription('Show every account linked to a member through shared IPs')))
  .addSubcommand(s =>
    s.setName('ip').setDescription('Show every account that used an IP address')
      .addStringOption(o => o.setName('address').setDescription('IP address').setRequired(true)))
  .addSubcommand(s => userOpt(s.setName('approve').setDescription('Manually verify a member (e.g. one held for review)')))
  .addSubcommand(s =>
    userOpt(s.setName('reject').setDescription('Reject a member\'s verification'))
      .addStringOption(o => o.setName('action').setDescription('What to do').setRequired(true).addChoices(
        { name: 'Deny (stays in server, cannot verify)', value: 'deny' }, { name: 'Kick', value: 'kick' }, { name: 'Ban', value: 'ban' })))
  .addSubcommand(s => userOpt(s.setName('unverify').setDescription('Remove the verified role and make a member verify again')))
  .addSubcommand(s =>
    s.setName('blockip').setDescription('Block an IP: anyone verifying from it is kicked')
      .addStringOption(o => o.setName('address').setDescription('IP address').setRequired(true)))
  .addSubcommand(s =>
    s.setName('unblockip').setDescription('Remove an IP from the block list')
      .addStringOption(o => o.setName('address').setDescription('IP address').setRequired(true)))
  .addSubcommand(s => userOpt(s.setName('forget').setDescription('Delete everything stored about a member (IPs, history)')));

const say = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral });
const IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const dt = ms => (ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'unknown');
const STATUS = { unverified: 'unverified', verified: 'verified', held: 'waiting for review', denied: 'denied', kicked: 'kicked', banned: 'banned' };

function userEmbed(guild, c, uid, title) {
  const g = v.data.guild(guild.id);
  const u = g.users[uid];
  const em = embed(title, `<@${uid}> (\`${uid}\`)`, 'blue');
  if (!u) return em.setDescription(`<@${uid}> (\`${uid}\`)\nNo verification record yet.`);
  em.addFields(
    { name: 'Status', value: `${STATUS[u.status] || u.status}${u.banned ? ' · **banned**' : ''}${u.approvedBy ? ` · approved by <@${u.approvedBy}>` : ''}`, inline: true },
    { name: 'Risk', value: u.risk != null ? `**${v.levelOf(u.risk)}** (${u.risk})` : 'n/a', inline: true },
    { name: 'Method', value: u.via || 'n/a', inline: true },
    { name: 'Account created', value: dt(u.createdAt), inline: true },
    { name: 'Joined', value: dt(u.joinedAt), inline: true },
    { name: 'Verified', value: dt(u.verifiedAt), inline: true }
  );
  if (u.flags?.length) em.addFields({ name: `${e('warning')} Flags`, value: u.flags.map(f => `• ${f}`).join('\n').slice(0, 1024) });
  const ips = Object.entries(u.ips || {});
  em.addFields({
    name: `${e('globe')} IPs (${ips.length})`,
    value: ips.length
      ? ips.slice(0, 10).map(([ip, d]) => `${v.showIp(c, ip)} · ${d.count}x · last ${dt(d.last)}${d.geo ? ` · ${[d.geo.city, d.geo.country].filter(Boolean).join(', ')}${d.geo.isp ? ` (${d.geo.isp})` : ''}` : ''}`).join('\n').slice(0, 1024)
      : '_none: IPs are only collected in **web** mode_',
  });
  return em;
}

function clusterField(guild, c, uid) {
  const g = v.data.guild(guild.id);
  const cl = v.data.cluster(guild.id, uid);
  if (!cl.size) return null;
  const rows = [...cl.entries()].sort((a, b) => a[1] - b[1]).slice(0, 12).map(([id, depth]) => {
    const o = g.users[id] || {};
    const st = o.banned ? `${e('ban')} banned` : STATUS[o.status] || o.status || 'unknown';
    const shared = Object.keys(o.ips || {}).filter(ip => g.users[uid]?.ips[ip]);
    return `${depth > 1 ? '↳ ' : ''}<@${id}> (\`${o.tag || id}\`) · ${st}${shared.length ? ` · ${shared.map(ip => v.showIp(c, ip)).join(', ')}` : ' · linked indirectly'}`;
  });
  if (cl.size > 12) rows.push(`...and ${cl.size - 12} more`);
  return { name: `${e('users')} Linked accounts (${cl.size})`, value: rows.join('\n').slice(0, 1024) };
}

module.exports = {
  data: builder,

  async execute(i) {
    const sub = i.options.getSubcommand();
    const c = v.cfg(i.guild.id);

    if (sub === 'setup') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const channel = i.options.getChannel('channel');
      const role = i.options.getRole('role');
      const logs = i.options.getChannel('logs');
      const unverified = i.options.getRole('unverified_role');
      const mode = i.options.getString('mode');
      const warn = [];

      if (role.id === i.guild.id) return i.editReply('The verified role cannot be @everyone.');
      if (role.managed) return i.editReply('That role is managed by an integration and cannot be given by me.');
      if (role.comparePositionTo(i.guild.members.me.roles.highest) >= 0) warn.push(`${e('warning')} My role is **below** ${role}. Drag my role above it in Server Settings > Roles or I cannot verify anyone.`);
      if (unverified && unverified.comparePositionTo(i.guild.members.me.roles.highest) >= 0) warn.push(`${e('warning')} My role is below ${unverified} too.`);
      const perms = channel.permissionsFor(i.guild.members.me);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return i.editReply(`I can't post in ${channel}. Give me View Channel and Send Messages there.`);

      c.channelId = channel.id;
      c.roleId = role.id;
      c.unverifiedRoleId = unverified?.id ?? c.unverifiedRoleId;
      if (logs) c.logChannelId = logs.id;
      c.mode = mode || (env.clientSecret && env.webUrl ? 'web' : c.mode === 'web' ? 'captcha' : c.mode === 'button' ? 'captcha' : c.mode);
      c.messageId = null; // new channel = new panel
      store.save();

      if (c.mode === 'web' && (!env.clientSecret || !env.webUrl)) warn.push(`${e('warning')} Web mode needs \`CLIENT_SECRET\` and \`WEB_URL\` in the bot's \`.env\` (see the README). Until then members will see an error.`);
      if (!c.logChannelId && !store.guild(i.guild.id).logChannelId) warn.push(`${e('warning')} No logs channel is set. Run \`/verification logchannel\` or you won't see IPs, alts or reviews.`);
      try {
        const msg = await v.postPanel(i.guild);
        return i.editReply(
          [`${e('verified')} **Verification is ready.** Panel posted: ${msg.url}`,
            `Mode: **${c.mode}** · Verified role: ${role}${c.unverifiedRoleId ? ` · Unverified role: <@&${c.unverifiedRoleId}>` : ''} · Logs: ${c.logChannelId ? `<#${c.logChannelId}>` : 'main log channel'}`,
            `Remember: @everyone should only see ${channel}, and the verified role should see the rest of the server.`,
            ...warn].join('\n')
        );
      } catch (err) {
        return i.editReply(`${e('error')} Saved the settings but could not post the panel: ${err.message}`);
      }
    }

    if (sub === 'logchannel') {
      const ch = i.options.getChannel('channel');
      c.logChannelId = ch.id;
      store.save();
      await ch.send({ embeds: [embed(`${e('logs')} Verification logs`, 'Verifications, alt alerts and manual reviews will appear here.', 'blue')] }).catch(() => {});
      return say(i, `${e('logs')} Verification logs will go to ${ch}.`);
    }

    if (sub === 'mode') {
      c.mode = i.options.getString('type');
      store.save();
      let extra = '';
      if (c.mode === 'web' && (!env.clientSecret || !env.webUrl)) extra = `\n${e('warning')} \`CLIENT_SECRET\` / \`WEB_URL\` are not set in \`.env\` yet, so web mode cannot work.`;
      if (c.mode !== 'web') extra = `\n${e('info')} IPs can only be tracked in **web** mode.`;
      if (c.messageId) await v.postPanel(i.guild).catch(() => {});
      return say(i, `Verification mode is now **${c.mode}**. The panel was refreshed.${extra}`);
    }

    if (sub === 'customize') {
      const t = i.options.getString('title');
      const d = i.options.getString('description');
      const bl = i.options.getString('button_label');
      const be = i.options.getString('button_emoji');
      const col = i.options.getString('color');
      if (col && !/^#?[0-9a-fA-F]{6}$/.test(col.trim())) return say(i, 'Color must be a hex code like `#57f287`.');
      if (be && be.toLowerCase() !== 'reset' && /^<a?:\w+:\d+>$/.test(be.trim())) return say(i, 'Server-owned custom emojis are not used on Oscar panels. Use a Unicode emoji or `reset` to use Oscar’s application emoji.');
      if (be && be.toLowerCase() !== 'reset' && !/\p{Extended_Pictographic}/u.test(be)) return say(i, 'Enter a valid Unicode emoji or `reset` to use Oscar’s application emoji.');
      if (t) c.panel.title = t;
      if (d) c.panel.description = d.toLowerCase() === 'reset' ? null : d;
      if (bl) c.panel.buttonLabel = bl;
      if (be) c.panel.buttonEmoji = be.toLowerCase() === 'reset' ? null : be.trim();
      if (col) c.panel.color = '#' + col.trim().replace('#', '');
      store.save();
      if (!c.channelId) return say(i, 'Saved. Run `/verification setup` to post the panel.');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try { await v.postPanel(i.guild); return i.editReply('Panel updated.'); } catch (err) { return i.editReply(`Saved, but the panel could not be updated: ${err.message}`); }
    }

    if (sub === 'panel') {
      if (!c.channelId || !c.roleId) return say(i, 'Run `/verification setup` first.');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try { const m = await v.postPanel(i.guild); return i.editReply(`Panel is live: ${m.url}`); } catch (err) { return i.editReply(`Could not post the panel: ${err.message}`); }
    }

    if (sub === 'toggle') {
      const f = i.options.getString('feature');
      c[f] = i.options.getBoolean('enabled');
      store.save();
      let extra = '';
      if (['altDetection', 'blockVpn', 'ipLookup'].includes(f) && c[f] && c.mode !== 'web') extra = `\n${e('info')} This only works in **web** mode, because that is the only mode that can see IPs.`;
      if (f === 'ipLookup' && c[f]) extra += `\n${e('info')} Visitor IPs are sent to ip-api.com for the lookup (free plan is non-commercial).`;
      return say(i, `${TOGGLES[f]}: **${c[f] ? 'ON' : 'OFF'}**${extra}`);
    }

    if (sub === 'set') {
      const k = i.options.getString('setting');
      const val = i.options.getInteger('value');
      if (k === 'maxAttempts' && val < 1) return say(i, 'Must be at least 1.');
      c[k] = val;
      store.save();
      return say(i, `${SETTINGS[k]}: **${val}**`);
    }

    if (sub === 'altaction') {
      c.altAction = i.options.getString('type');
      store.save();
      return say(i, `Members who share an IP with another account will now be: **${c.altAction === 'log' ? 'logged only' : c.altAction}**.`);
    }

    if (sub === 'evasionaction') {
      c.evasionAction = i.options.getString('type');
      store.save();
      return say(i, `Members who share an IP with a banned account will now be: **${c.evasionAction}**.`);
    }

    if (sub === 'ipdisplay') {
      c.ipDisplay = i.options.getString('type');
      store.save();
      return say(i, `IPs are now shown as: **${c.ipDisplay}**.`);
    }

    if (sub === 'status') {
      const g = v.data.guild(i.guild.id);
      const counts = {};
      for (const u of Object.values(g.users)) counts[u.status] = (counts[u.status] || 0) + 1;
      const onoff = k => (c[k] ? 'ON' : 'OFF');
      const webReady = !!(env.clientSecret && env.webUrl);
      const em = embed(`${e('verified')} Verification`, null, 'blue').addFields(
        {
          name: 'Setup',
          value:
            `Panel: ${c.channelId ? `<#${c.channelId}>` : '**not set up** (`/verification setup`)'}\n` +
            `Verified role: ${c.roleId ? `<@&${c.roleId}>` : 'not set'}\nUnverified role: ${c.unverifiedRoleId ? `<@&${c.unverifiedRoleId}>` : 'none'}\n` +
            `Logs: ${c.logChannelId ? `<#${c.logChannelId}>` : store.guild(i.guild.id).logChannelId ? `<#${store.guild(i.guild.id).logChannelId}> (main log channel)` : '**not set**'}\n` +
            `Mode: **${c.mode}**${c.mode === 'web' ? ` · web login: ${webReady ? '**ready**' : '**NOT configured** (CLIENT_SECRET / WEB_URL)'}` : ' · IP tracking needs web mode'}`,
        },
        { name: 'Checks', value: Object.entries(TOGGLES).map(([k, n]) => `${n}: **${onoff(k)}**`).join('\n') },
        {
          name: 'Rules',
          value:
            `Shares an IP with another account: **${c.altAction}**\nShares an IP with a banned account: **${c.evasionAction}**\n` +
            Object.entries(SETTINGS).map(([k, n]) => `${n}: **${c[k]}**`).join('\n') + `\nIP display: **${c.ipDisplay}** · Blocked IPs: **${g.blockedIps.length}**`,
        },
        { name: 'Members', value: ['verified', 'held', 'unverified', 'denied', 'kicked', 'banned'].map(k => `${STATUS[k]}: **${counts[k] || 0}**`).join(' · ') + `\nWith stored IPs: **${Object.values(g.users).filter(u => Object.keys(u.ips || {}).length).length}**` }
      );
      return i.reply({ embeds: [em], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'lookup') {
      const u = i.options.getUser('user');
      const em = userEmbed(i.guild, c, u.id, `${e('user')} Verification record`).setThumbnail(u.displayAvatarURL());
      const f = clusterField(i.guild, c, u.id);
      if (f) em.addFields(f);
      return i.reply({ embeds: [em], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'alts') {
      const u = i.options.getUser('user');
      const f = clusterField(i.guild, c, u.id);
      return i.reply({
        embeds: [embed(`${e('users')} Alt check`, `<@${u.id}> (\`${u.id}\`)\n${f ? '' : 'No linked accounts found. (Alts can only be found in **web** mode, where IPs are collected.)'}`, f ? 'orange' : 'green').addFields(...(f ? [f] : []))],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'ip') {
      const ip = i.options.getString('address').trim();
      if (!IP_RE.test(ip)) return say(i, 'That does not look like an IP address.');
      const g = v.data.guild(i.guild.id);
      const ids = g.ipIndex[ip] || [];
      if (!ids.length) return say(i, `No account has used ${v.showIp(c, ip)} here.${g.blockedIps.includes(ip) ? ' (It is on the block list.)' : ''}`);
      const rows = ids.slice(0, 20).map(id => `<@${id}> (\`${g.users[id]?.tag || id}\`) · ${g.users[id]?.banned ? 'banned' : STATUS[g.users[id]?.status] || 'unknown'} · last ${dt(g.users[id]?.ips[ip]?.last)}`);
      return i.reply({ embeds: [embed(`${e('globe')} ${v.showIp(c, ip)}`, rows.join('\n') + (g.blockedIps.includes(ip) ? '\n\n**This IP is on the block list.**' : ''), ids.length > 1 ? 'orange' : 'blue')], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'approve') {
      const u = i.options.getUser('user');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await v.approve(i.guild, u.id, i.user);
      return i.editReply(r.ok ? `${e('success')} ${u} is now verified.` : r.error);
    }

    if (sub === 'reject') {
      const u = i.options.getUser('user');
      const action = i.options.getString('action');
      if (action !== 'deny' && !i.memberPermissions.has(action === 'ban' ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers)) return say(i, `You need the ${action === 'ban' ? 'Ban' : 'Kick'} Members permission for that.`);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await v.reject(i.guild, u.id, i.user, action);
      return i.editReply(r.ok ? `${e('success')} ${u}: **${action}** done.` : r.error);
    }

    if (sub === 'unverify') {
      const u = i.options.getUser('user');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const inServer = await v.unverify(i.guild, u.id);
      return i.editReply(inServer ? `${u} must verify again.` : `${u} is not in the server; their record was reset.`);
    }

    if (sub === 'blockip' || sub === 'unblockip') {
      const ip = i.options.getString('address').trim();
      if (!IP_RE.test(ip)) return say(i, 'That does not look like an IP address.');
      const g = v.data.guild(i.guild.id);
      g.blockedIps = g.blockedIps.filter(x => x !== ip);
      if (sub === 'blockip') g.blockedIps.push(ip);
      v.data.save();
      return say(i, sub === 'blockip' ? `${e('ban')} ${v.showIp(c, ip)} is blocked: anyone verifying from it is kicked.` : `${v.showIp(c, ip)} is no longer blocked.`);
    }

    if (sub === 'forget') {
      const u = i.options.getUser('user');
      const done = v.data.forget(i.guild.id, u.id);
      return say(i, done ? `${e('success')} Everything stored about ${u} was deleted.` : 'Nothing was stored about that user.');
    }
  },
};
