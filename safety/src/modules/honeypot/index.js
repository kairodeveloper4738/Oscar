const { EmbedBuilder, PermissionsBitField } = require('discord.js');
const store = require('../../utils/store');
const { sendHoneypotLog } = require('../../utils/logger');
const { debug } = require('../../utils/env');
const { fmtDuration, handleButton } = require('./ui');
const invites = require('./invite');
const appeals = require('./appeals');
const { e, resolveMarkup } = require('../../utils/emojis');

const MAX_PAGES_PER_CHANNEL = 10; // safety cap: 10 x 100 messages per channel

// Links, invites, www., and bare domains (e.g. "free-nitro.gift", "evil.ru")
const LINK_REGEX =
  /(https?:\/\/|www\.|discord\.gg\/|discord(app)?\.com\/invite\/|t\.me\/|bit\.ly\/|tenor\.com|giphy\.com)\S*|\b[a-z0-9][a-z0-9-]*\.(com|net|org|gg|io|xyz|ru|gift|ly|me|co|tk|ml|ga|cf|gq|top|club|site|online|app|link|click|live|info|biz|cc|to|tv|us|uk|de|fr|cn|in|ng|su|pw|ws)\b/i;

const handled = new Set();
const warnedChannels = new Set();
const dbg = (...a) => { if (debug) console.log('[honeypot]', ...a); };

function isHoneypotChannel(guildId, channelId) {
  if (!guildId) return false;
  return store.guild(guildId).honeypotChannelIds.includes(channelId);
}

// Restricted content only. Plain text is handled by the server's plain-text setting.
function detect(message) {
  const reasons = [];
  if (message.attachments?.size) reasons.push('File / image / media attachment');
  if (message.stickers?.size) reasons.push('Sticker');
  if (message.embeds?.length) reasons.push('Embed-generating content');
  if (message.poll) reasons.push('Poll');
  if (message.content && LINK_REGEX.test(message.content)) reasons.push('Link / invite / domain');
  return reasons;
}

function defang(str) {
  return (str || '')
    .replace(/https?:\/\//gi, 'hxxp://')
    .replace(/`/g, "'")
    .slice(0, 900);
}

// Deletes everything the user sent in the last `minutes` minutes, in every channel the bot can see.
async function purgeRecent(guild, userId, minutes) {
  if (!(minutes > 0)) return 0;
  const cutoff = Date.now() - minutes * 60 * 1000;
  const me = guild.members.me;
  const fetched = await guild.channels.fetch().catch(() => guild.channels.cache);
  const need = [
    PermissionsBitField.Flags.ViewChannel,
    PermissionsBitField.Flags.ReadMessageHistory,
    PermissionsBitField.Flags.ManageMessages,
  ];

  const channels = [...fetched.values()].filter(
    (c) => c && c.isTextBased() && !c.isThread() && c.permissionsFor(me)?.has(need),
  );

  let total = 0;
  await Promise.all(
    channels.map(async (ch) => {
      let before;
      for (let page = 0; page < MAX_PAGES_PER_CHANNEL; page++) {
        const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        if (!batch || batch.size === 0) break;

        const mine = batch.filter((m) => m.author.id === userId && m.createdTimestamp >= cutoff);
        if (mine.size) {
          const deleted = await ch.bulkDelete(mine, true).catch(() => null);
          total += deleted?.size ?? 0;
        }

        const oldest = batch.last();
        if (batch.size < 100 || oldest.createdTimestamp < cutoff) break;
        before = oldest.id;
      }
    }),
  );
  return total;
}

const REMOVAL = new Set(['kick', 'softban', 'ban']);
const DAY_MS = 24 * 60 * 60 * 1000;

function outcomeSentence(s, done) {
  const days = s.honeypotBanDays ?? 0;
  switch (s.honeypotAction ?? 'timeout') {
    case 'delete': return 'Your message was deleted. No other action was taken.';
    case 'kick': return 'You were **kicked** from the server.';
    case 'softban': return 'You were **softbanned**: removed from the server and your recent messages deleted. You can rejoin.';
    case 'ban': return days > 0 ? `You were **banned for ${days} day${days === 1 ? '' : 's'}**.` : 'You were **banned** from the server.';
    default: return done === false
      ? 'Oscar could not apply the timeout; please contact server staff.'
      : `A **${fmtDuration(s.honeypotTimeoutHours)} timeout** was applied.`;
  }
}

function actionLabel(s) {
  const days = s.honeypotBanDays ?? 0;
  switch (s.honeypotAction ?? 'timeout') {
    case 'delete': return 'No punishment (delete only)';
    case 'kick': return 'Kick';
    case 'softban': return 'Softban';
    case 'ban': return days > 0 ? `Ban for ${days} day${days === 1 ? '' : 's'}` : 'Permanent ban';
    default: return `${fmtDuration(s.honeypotTimeoutHours)} timeout`;
  }
}

async function punish(message, reasons) {
  if (handled.has(message.id)) return;
  handled.add(message.id);
  const cleanupTimer = setTimeout(() => handled.delete(message.id), 60_000);
  cleanupTimer.unref?.();

  const guild = message.guild;
  const guildName = guild.name || 'this server';
  const s = store.guild(guild.id);
  const author = message.author;
  const action = s.honeypotAction ?? 'timeout';
  const removes = REMOVAL.has(action);
  const purgeMinutes = s.honeypotPurgeMinutes ?? 10;
  const auditReason = `Oscar • ${guildName} honeypot: ${reasons.join(', ')}`;

  const snapshot = {
    content: defang(message.content),
    files: [...(message.attachments?.values() ?? [])].map((a) => a.name).slice(0, 10),
    stickers: [...(message.stickers?.values() ?? [])].map((st) => st.name).slice(0, 5),
  };

  // Written down first, so the warning DM can carry an appeal button that points at it.
  let incidentId = null;
  if (action !== 'delete' && appeals.enabled(guild.id)) {
    try {
      incidentId = appeals.createIncident({
        guildId: guild.id, userId: author.id, action,
        banDays: action === 'ban' ? (s.honeypotBanDays ?? 0) : 0,
        reasons, snapshot: snapshot.content, accountCreated: author.createdTimestamp,
      });
    } catch (e) {
      console.error('Could not record the honeypot incident:', e.message);
    }
  }

  // 1) delete the triggering message instantly
  let deleted = false;
  try {
    await message.delete();
    deleted = true;
  } catch (e) {
    console.error('Could not delete message - give the bot Manage Messages in this channel:', e.message);
  }

  const member = message.member ?? (action === 'delete' ? null : await guild.members.fetch(author.id).catch(() => null));

  // 2) the DM. A member who is removed can no longer be reached once they are gone, so it goes first.
  let dmSent = false;
  let inviteNote = null;

  const sendDm = async (actionDone) => {
    if (s.honeypotDm === false) return;

    let inviteBlock = '';
    const wantsInvite = action === 'kick' || action === 'softban' || (action === 'ban' && (s.honeypotBanDays ?? 0) > 0);
    if (wantsInvite && s.honeypotInvite) {
      const found = await invites.forDm(guild).catch(() => null);
      if (found?.url) {
        inviteBlock = `\n\n**${action === 'ban' ? 'Rejoin after your ban ends' : 'Rejoin the server'}:** ${found.url}`;
        inviteNote = found.renewed ? 'sent (a new link was created)' : 'sent';
      } else if (found?.problem) {
        inviteNote = `not sent (${found.problem})`;
      }
    }

    const note = String(s.honeypotDmNote ?? '').trim();

    const appealRow = incidentId ? appeals.buttonFor(guild.id, incidentId, action) : null;

    try {
      await author.send({
        components: appealRow ? [appealRow] : [],
        embeds: [
          new EmbedBuilder()
            .setColor(0xed4245)
            .setTitle(`${resolveMarkup('oscar_warning')} Honeypot warning`.trim())
            .setDescription(
              `You triggered the **${guildName} honeypot channel**.\n\n` +
                `**Detected:** ${reasons.join(', ')}\n` +
                `**Action:** ${outcomeSentence(s, actionDone)}` +
                (purgeMinutes > 0 && action !== 'delete' ? ` Your messages from the last ${purgeMinutes} minutes were deleted.` : '') +
                (note ? `\n\n${note}` : '') +
                inviteBlock +
                '\n\nThis channel exists to catch compromised accounts, token grabbers, raid bots, and spam. ' +
                'If you did not post this yourself, your account may be compromised - please:\n' +
                '• Change your Discord password\n' +
                '• Remove suspicious authorized apps\n' +
                '• Enable 2FA\n' +
                '• Contact staff through the proper support channel',
            ),
        ],
      });
      dmSent = true;
    } catch {}
  };

  // 3) the action
  let done = action === 'delete';
  let actionError = null;

  const act = async () => {
    if (action === 'delete') return;

    try {
      if (action === 'timeout') {
        if (!member) throw new Error('Member not found');
        await member.timeout((s.honeypotTimeoutHours ?? 24) * 60 * 60 * 1000, auditReason);
      } else if (action === 'kick') {
        if (!member) throw new Error('Member not found');
        await member.kick(auditReason);
      } else if (action === 'softban') {
        const seconds = Math.max(1, s.honeypotBanDeleteDays ?? 1) * 86400;
        await guild.members.ban(author.id, { deleteMessageSeconds: seconds, reason: auditReason });
        await guild.members.unban(author.id, 'Honeypot softban: lifting the ban straight away');
      } else if (action === 'ban') {
        await guild.members.ban(author.id, { deleteMessageSeconds: (s.honeypotBanDeleteDays ?? 1) * 86400, reason: auditReason });
        const days = s.honeypotBanDays ?? 0;
        if (days > 0) require('../../../../services/tempBans').add(guild.id, author.id, Date.now() + days * DAY_MS);
      }
      done = true;
    } catch (e) {
      actionError = e.message;
      console.error(`Honeypot ${action} failed - the bot role must be above theirs and needs the matching permission:`, e.message);
    }
  };

  if (removes) {
    await sendDm();
    await act();
  } else {
    await act();
  }

  // 4) wipe their last X minutes of messages server-wide
  let purged = 0;
  if (purgeMinutes > 0 && action !== 'delete') {
    try {
      purged = await purgeRecent(guild, author.id, purgeMinutes);
    } catch (e) {
      console.error('purge failed:', e);
    }
  }

  if (!removes) await sendDm(done);

  // 5) send the honeypot event to the honeypot log channel (or the normal log channel)
  const lines = [
    `${deleted ? e('hp_done') : e('hp_fail')} Triggering message deleted`,
    purgeMinutes > 0 && action !== 'delete'
      ? `${purged ? e('hp_done') : e('hp_fail')} ${purged} other message(s) purged (last ${purgeMinutes} min, all channels)`
      : null,
    `${done ? e('hp_done') : e('hp_fail')} ${actionLabel(s)}${actionError ? ` (${actionError})` : ''}`,
    s.honeypotDm === false ? null : `${dmSent ? e('hp_done') : e('hp_fail')} DM warning${dmSent ? '' : ' (DMs closed)'}`,
    inviteNote ? `${inviteNote.startsWith('sent') ? e('hp_done') : e('hp_fail')} Invite link ${inviteNote}` : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`${e('hp_trap')} Honeypot triggered`)
    .setThumbnail(author.displayAvatarURL())
    .addFields(
      { name: 'User', value: `${author} (\`${author.tag}\`)\nID: \`${author.id}\``, inline: true },
      { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
      { name: 'Account created', value: `<t:${Math.floor(author.createdTimestamp / 1000)}:R>`, inline: true },
      { name: 'Detected', value: reasons.map((r) => `• ${r}`).join('\n') },
      { name: 'Actions', value: lines.join('\n') },
    );

  if (snapshot.content) embed.addFields({ name: 'Content (defanged)', value: `\`\`\`${snapshot.content}\`\`\`` });
  if (snapshot.files.length) embed.addFields({ name: 'Files', value: snapshot.files.join('\n').slice(0, 1000) });
  if (snapshot.stickers.length) embed.addFields({ name: 'Stickers', value: snapshot.stickers.join(', ') });

  await sendHoneypotLog(guild, embed);
}

/**
 * Called from the messageCreate event.
 * Returns true if the message was in a honeypot channel (so auto-mod should skip it).
 * Applies to everyone, staff included - staff accounts get hacked too.
 */
async function handleMessage(message) {
  try {
    if (!message.guildId || !isHoneypotChannel(message.guildId, message.channelId)) return false;
    if (message.partial) message = await message.fetch().catch(() => null);
    if (!message || !message.author || message.author.bot) return true;

    dbg(`msg from ${message.author.tag} in #${message.channel?.name} | honeypot channel: true`);

    // warn (once) if the bot can't actually delete here
    if (!warnedChannels.has(message.channelId)) {
      const perms = message.channel.permissionsFor(message.guild.members.me);
      const missing = ['ViewChannel', 'ManageMessages', 'ReadMessageHistory'].filter((n) => !perms?.has(n));
      if (missing.length) {
        warnedChannels.add(message.channelId);
        console.warn(`Bot is missing [${missing.join(', ')}] in #${message.channel.name}. It cannot delete messages there.`);
      }
    }

    const reasons = detect(message);
    dbg(`detected: ${reasons.length ? reasons.join(', ') : 'plain text only'}`);

    if (reasons.length) {
      await punish(message, reasons);
      return true;
    }

    // Plain text follows the server's setting: delete it (default), punish it like
    // everything else, or leave it alone.
    const policy = store.guild(message.guildId).honeypotPlainText ?? 'delete';

    if (policy === 'punish') {
      await punish(message, ['Message sent in honeypot channel']);
    } else if (policy === 'delete') {
      await message.delete().catch((e) => console.error('Could not delete plain text in honeypot channel:', e.message));
    }

    return true;
  } catch (e) {
    console.error('honeypot messageCreate:', e);
    return true;
  }
}

// Embeds from links often arrive a moment later via an edit - catch those too
async function handleUpdate(message) {
  try {
    if (!message.guildId || !isHoneypotChannel(message.guildId, message.channelId)) return false;
    if (message.partial) message = await message.fetch().catch(() => null);
    if (!message || !message.author || message.author.bot) return true;

    const reasons = detect(message);
    if (reasons.length) await punish(message, reasons);
    return true;
  } catch (e) {
    console.error('honeypot messageUpdate:', e);
    return true;
  }
}

module.exports = { handleMessage, handleUpdate, handleButton, isHoneypotChannel, detect, punish, purgeRecent, LINK_REGEX };
