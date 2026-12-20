'use strict';

// HONEYPOT APPEALS
//
// Most people caught by a honeypot are real members whose account was hacked.
// The warning DM carries a button, "My account was compromised". It opens a short
// form, and staff get the appeal with the facts they need and three buttons:
// Approve, Deny and Ask a question. Approve undoes the action.
//
// Every control has a custom ID that starts with "oscar_ap:". The button works
// from the DM even after a kick or a ban, because it belongs to the bot's own DM
// and not to the server.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  PermissionFlagsBits, MessageFlags,
} = require('discord.js');
const database = require('../../../../services/database');
const embeds = require('../../../../utils/embeds');
const tempBans = require('../../../../services/tempBans');
const store = require('../../utils/store');
const { sendHoneypotLog } = require('../../utils/logger');
const invites = require('./invite');

const PREFIX = 'oscar_ap:';
const DAY_MS = 24 * 60 * 60 * 1000;
const APPEAL_WINDOW_MS = 7 * DAY_MS;
const KEEP_INCIDENTS_MS = 30 * DAY_MS;
const MAX_TEXT = 900;

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });
const none = { parse: [] };
const row = (...parts) => new ActionRowBuilder().addComponents(...parts);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`${PREFIX}${id}`).setLabel(label).setStyle(style);

const channelFor = (guildId) => store.guild(guildId).honeypotAppealChannelId || null;
const enabled = (guildId) => !!channelFor(guildId);

// Incidents: what happened, kept long enough to appeal

function createIncident({ guildId, userId, action, banDays = 0, reasons = [], snapshot = '', accountCreated = null, now = Date.now() }) {
  return Number(database.db.prepare(
    'INSERT INTO honeypot_incidents(guild_id, user_id, action, ban_days, reasons, snapshot, account_created, created_at) VALUES(?,?,?,?,?,?,?,?)'
  ).run(guildId, userId, action, banDays, reasons.join(', '), String(snapshot).slice(0, 400), accountCreated, now).lastInsertRowid);
}

const getIncident = (id) => database.db.prepare('SELECT * FROM honeypot_incidents WHERE id=?').get(id) || null;
const getAppeal = (id) => database.db.prepare('SELECT * FROM honeypot_appeals WHERE id=?').get(id) || null;
const appealFor = (incidentId) => database.db.prepare('SELECT * FROM honeypot_appeals WHERE incident_id=?').get(incidentId) || null;

/** The button row for the warning DM, or null when appeals are off or nothing was done. */
function buttonFor(guildId, incidentId, action) {
  if (!enabled(guildId) || action === 'delete') return null;
  return row(button(`open:${incidentId}`, 'My account was compromised'));
}

// What staff see

const ACTION_TEXT = { timeout: 'Timeout', kick: 'Kick', softban: 'Softban', ban: 'Ban' };
const STATUS_TEXT = { open: 'Waiting for a decision', approved: 'Approved', denied: 'Denied', expired: 'Expired with no decision' };

function appealMessage(appeal, incident, guild) {
  const decided = appeal.status !== 'open';
  const fields = [
    { name: 'Member', value: `<@${appeal.user_id}> (\`${appeal.user_id}\`)`, inline: true },
    { name: 'Account created', value: incident.account_created ? `<t:${Math.floor(incident.account_created / 1000)}:R>` : 'Unknown', inline: true },
    { name: 'Action taken', value: `${ACTION_TEXT[incident.action] ?? incident.action}${incident.ban_days ? ` for ${incident.ban_days} days` : ''}`, inline: true },
    { name: 'What set it off', value: incident.reasons || 'Not recorded' },
  ];
  if (incident.snapshot) fields.push({ name: 'Content (defanged)', value: `\`\`\`${incident.snapshot.replace(/`/g, "'").slice(0, 400)}\`\`\`` });
  fields.push({ name: 'What happened, in their words', value: appeal.what_happened?.slice(0, 1000) || 'No answer' });
  fields.push({ name: 'How they secured the account', value: appeal.secured?.slice(0, 1000) || 'No answer' });
  fields.push({
    name: 'Status',
    value: decided
      ? `${STATUS_TEXT[appeal.status]}${appeal.decided_by ? ` by <@${appeal.decided_by}>` : ''}${appeal.decided_at ? ` <t:${Math.floor(appeal.decided_at / 1000)}:R>` : ''}${appeal.note ? `\n${appeal.note.slice(0, 300)}` : ''}`
      : `${STATUS_TEXT.open}. Expires <t:${Math.floor((appeal.created_at + APPEAL_WINDOW_MS) / 1000)}:R>.`,
  });

  return {
    embeds: [embeds.card({ title: `Honeypot appeal ${appeal.id}`, fields })],
    components: decided ? [] : [row(button(`ok:${appeal.id}`, 'Approve', ButtonStyle.Success), button(`no:${appeal.id}`, 'Deny', ButtonStyle.Danger), button(`q:${appeal.id}`, 'Ask a question'))],
    allowedMentions: none,
  };
}

async function refresh(client, appeal) {
  const incident = getIncident(appeal.incident_id);
  const guild = client.guilds.cache.get(appeal.guild_id);
  if (!incident || !guild || !appeal.channel_id) return;

  const channel = guild.channels.cache.get(appeal.channel_id);
  const message = await channel?.messages?.fetch(appeal.message_id).catch(() => null);
  if (message) await message.edit(appealMessage(appeal, incident, guild)).catch(() => {});
}

// Forms

const field = (id, label, { style = TextInputStyle.Paragraph, required = true, max = MAX_TEXT } = {}) =>
  row(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max));

const appealForm = (incidentId) => new ModalBuilder().setCustomId(`${PREFIX}form:${incidentId}`).setTitle('Appeal').addComponents(
  field('what', 'What happened?'),
  field('secured', 'What did you do to secure the account?')
);

const textForm = (id, title, label, required = true) =>
  new ModalBuilder().setCustomId(`${PREFIX}${id}`).setTitle(title).addComponents(field('text', label, { required }));

// Deciding

/** The permission a person needs to undo this kind of action. */
function permissionFor(action) {
  if (action === 'timeout') return PermissionFlagsBits.ModerateMembers;
  if (action === 'kick') return PermissionFlagsBits.KickMembers;
  return PermissionFlagsBits.BanMembers;
}

const isStaff = (interaction) =>
  interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);

/** Undoes the action. Returns what was done, in words. */
async function reverse(guild, incident) {
  const id = incident.user_id;

  if (incident.action === 'timeout') {
    const member = await guild.members.fetch(id).catch(() => null);
    if (member) await member.timeout(null, 'Honeypot appeal approved');
    return member ? 'The timeout was removed.' : 'They are not in the server, so there is nothing to remove.';
  }

  if (incident.action === 'ban') {
    await guild.members.unban(id, 'Honeypot appeal approved').catch((error) => {
      if (error?.code !== 10026) throw error; // 10026 means they were not banned any more
    });
    tempBans.remove(guild.id, id);
    return 'The ban was lifted.';
  }

  return 'They were already able to rejoin.';
}

async function notify(user, payload) {
  try { await user.send(payload); return true; } catch { return false; }
}

async function decide(interaction, appeal, outcome, note = null) {
  const guild = interaction.guild;
  const incident = getIncident(appeal.incident_id);
  const now = Date.now();

  let detail = '';
  let link = '';

  if (outcome === 'approved') {
    detail = await reverse(guild, incident);

    // A member who is out of the server gets a way back in, if the server set one up.
    if (['kick', 'softban', 'ban'].includes(incident.action) && store.guild(guild.id).honeypotInvite) {
      const found = await invites.forDm(guild).catch(() => null);
      if (found?.url) link = `\n\n**Rejoin the server:** ${found.url}`;
    }
  }

  database.db.prepare('UPDATE honeypot_appeals SET status=?, decided_by=?, decided_at=?, note=? WHERE id=?')
    .run(outcome, interaction.user.id, now, note, appeal.id);
  const updated = getAppeal(appeal.id);

  const user = await interaction.client.users.fetch(appeal.user_id).catch(() => null);
  const text = outcome === 'approved'
    ? `Your appeal in **${guild.name}** was approved. ${detail}${link}`
    : `Your appeal in **${guild.name}** was not approved.${note ? `\n\n${note}` : ''}`;
  const delivered = user ? await notify(user, { embeds: [embeds.card({ title: outcome === 'approved' ? 'Appeal approved' : 'Appeal decision', description: text })] }) : false;

  await refresh(interaction.client, updated);
  await sendHoneypotLog(guild, embeds.card({
    title: `Honeypot appeal ${outcome}`,
    description: `<@${interaction.user.id}> ${outcome === 'approved' ? 'approved' : 'denied'} the appeal from <@${appeal.user_id}>. ${detail}`,
  })).catch(() => {});

  return { delivered, detail };
}

// Handling

async function handle(interaction) {
  const [, action, idText] = interaction.customId.split(':');
  const id = Number(idText);

  switch (action) {
    case 'open': return openForm(interaction, id);
    case 'form': return submitAppeal(interaction, id);
    case 'ans': return interaction.showModal(textForm(`am:${id}`, 'Your answer', 'Your answer'));
    case 'am': return relayAnswer(interaction, id);
    default: return handleStaff(interaction, action, id);
  }
}

async function openForm(interaction, incidentId) {
  const incident = getIncident(incidentId);
  if (!incident || incident.user_id !== interaction.user.id) return interaction.reply(ephemeral('This appeal is not available.'));
  if (Date.now() - incident.created_at > APPEAL_WINDOW_MS) return interaction.reply(ephemeral('The time to appeal this has passed. You had 7 days.'));
  if (appealFor(incidentId)) return interaction.reply(ephemeral('You have already sent an appeal for this. The staff will answer it here.'));
  if (!enabled(incident.guild_id)) return interaction.reply(ephemeral('Appeals are turned off in this server.'));
  return interaction.showModal(appealForm(incidentId));
}

async function submitAppeal(interaction, incidentId) {
  const incident = getIncident(incidentId);
  if (!incident || incident.user_id !== interaction.user.id) return interaction.reply(ephemeral('This appeal is not available.'));
  if (appealFor(incidentId)) return interaction.reply(ephemeral('You have already sent an appeal for this.'));

  const guild = interaction.client.guilds.cache.get(incident.guild_id);
  const channel = guild?.channels.cache.get(channelFor(incident.guild_id));
  if (!guild || !channel?.isTextBased?.()) return interaction.reply(ephemeral('The staff cannot receive appeals right now. Please contact them another way.'));

  const now = Date.now();
  const appealId = Number(database.db.prepare(
    'INSERT INTO honeypot_appeals(incident_id, guild_id, user_id, what_happened, secured, created_at) VALUES(?,?,?,?,?,?)'
  ).run(incidentId, incident.guild_id, incident.user_id,
    interaction.fields.getTextInputValue('what').trim().slice(0, MAX_TEXT),
    interaction.fields.getTextInputValue('secured').trim().slice(0, MAX_TEXT), now).lastInsertRowid);

  const appeal = getAppeal(appealId);
  const sent = await channel.send(appealMessage(appeal, incident, guild));
  database.db.prepare('UPDATE honeypot_appeals SET channel_id=?, message_id=? WHERE id=?').run(channel.id, sent.id, appealId);

  const done = { embeds: [embeds.card({ title: 'Appeal sent', description: `The staff of **${guild.name}** have your appeal. They will answer you here.` })], components: [] };
  return (interaction.isMessageComponent?.() || interaction.isFromMessage?.()) ? interaction.update(done) : interaction.reply(done);
}

async function handleStaff(interaction, action, id) {
  if (!interaction.guild || !isStaff(interaction)) return interaction.reply(ephemeral('Only staff can do that.'));

  const appeal = getAppeal(id);
  if (!appeal || appeal.guild_id !== interaction.guild.id) return interaction.reply(ephemeral('That appeal is no longer there.'));

  const incident = getIncident(appeal.incident_id);

  if (appeal.status !== 'open') return interaction.reply(ephemeral(`That appeal was already decided: ${STATUS_TEXT[appeal.status].toLowerCase()}.`));

  switch (action) {
    case 'ok': {
      if (!interaction.memberPermissions.has(permissionFor(incident.action))) {
        return interaction.reply(ephemeral(`You need permission to undo a ${ACTION_TEXT[incident.action]?.toLowerCase() ?? 'action'} to approve this.`));
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      try {
        const result = await decide(interaction, appeal, 'approved');
        return interaction.editReply(`Approved. ${result.detail} ${result.delivered ? 'I told the member.' : 'I could not DM the member.'}`);
      } catch (error) {
        return interaction.editReply('I could not undo that. Check that I have the permission and that my role is above theirs, then try again.');
      }
    }
    case 'no': return interaction.showModal(textForm(`nom:${id}`, 'Deny the appeal', 'Reason for the member (optional)', false));
    case 'nom': {
      const reason = interaction.fields.getTextInputValue('text').trim().slice(0, 500) || null;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await decide(interaction, appeal, 'denied', reason);
      return interaction.editReply(`Denied. ${result.delivered ? 'I told the member.' : 'I could not DM the member.'}`);
    }
    case 'q': return interaction.showModal(textForm(`qm:${id}`, 'Ask a question', 'Your question for the member'));
    case 'qm': {
      const question = interaction.fields.getTextInputValue('text').trim().slice(0, 700);
      const user = await interaction.client.users.fetch(appeal.user_id).catch(() => null);
      const ok = user && await notify(user, {
        embeds: [embeds.card({ title: `A question about your appeal in ${interaction.guild.name}`, description: question })],
        components: [row(button(`ans:${id}`, 'Answer', ButtonStyle.Primary))],
      });
      return interaction.reply(ephemeral(ok ? 'Your question was sent.' : 'I could not DM the member.'));
    }
    default: return interaction.reply(ephemeral('That option is no longer available.'));
  }
}

async function relayAnswer(interaction, appealId) {
  const appeal = getAppeal(appealId);
  if (!appeal || appeal.user_id !== interaction.user.id) return interaction.reply(ephemeral('That appeal is not available.'));

  const guild = interaction.client.guilds.cache.get(appeal.guild_id);
  const channel = guild?.channels.cache.get(appeal.channel_id);
  if (!channel) return interaction.reply(ephemeral('The staff cannot receive this right now.'));

  const answer = interaction.fields.getTextInputValue('text').trim().slice(0, 900);
  await channel.send({
    embeds: [embeds.card({ title: `Answer to appeal ${appeal.id}`, description: `<@${appeal.user_id}> answered:\n${answer}` })],
    reply: appeal.message_id ? { messageReference: appeal.message_id, failIfNotExists: false } : undefined,
    allowedMentions: none,
  });

  const done = { embeds: [embeds.card({ title: 'Answer sent', description: 'The staff have your answer.' })], components: [] };
  return (interaction.isMessageComponent?.() || interaction.isFromMessage?.()) ? interaction.update(done) : interaction.reply(done);
}

// Housekeeping

async function tick(client, now = Date.now()) {
  const stale = database.db.prepare("SELECT * FROM honeypot_appeals WHERE status='open' AND created_at<?").all(now - APPEAL_WINDOW_MS);

  for (const appeal of stale) {
    database.db.prepare("UPDATE honeypot_appeals SET status='expired', decided_at=? WHERE id=?").run(now, appeal.id);
    await refresh(client, getAppeal(appeal.id));
  }

  // Incidents nobody appealed are not kept for long.
  database.db.prepare('DELETE FROM honeypot_incidents WHERE created_at<? AND id NOT IN (SELECT incident_id FROM honeypot_appeals)').run(now - KEEP_INCIDENTS_MS);
}

let timer = null;

function start(client) {
  if (timer) return;
  tick(client).catch(() => {});
  timer = setInterval(() => tick(client).catch(() => {}), 60 * 60 * 1000);
  timer.unref?.();
}

module.exports = {
  PREFIX, APPEAL_WINDOW_MS, enabled, channelFor, createIncident, getIncident, getAppeal, appealFor,
  buttonFor, appealMessage, permissionFor, handle, tick, start,
};
