'use strict';

// Honeypot settings panel: what happens to members who trigger it, how plain
// text is treated, cleanup, the DM warning and the invite link. Every control
// has a custom ID starting with "oscar_hp:", so it keeps working after a restart.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
  ChannelSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder,
  ChannelType, PermissionFlagsBits, MessageFlags,
} = require('discord.js');
const store = require('../../utils/store');
const { sendHoneypotLog } = require('../../utils/logger');
const { buildPanel, fmtDuration } = require('./ui');
const invites = require('./invite');
const { pinPanel } = require('./pin');

const PREFIX = 'oscar_hp:';
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

const ACTIONS = {
  delete: ['Delete only', 'Delete the message and log it. No punishment.'],
  timeout: ['Timeout', 'Mute the member for the timeout length.'],
  kick: ['Kick', 'Remove the member. They can rejoin.'],
  softban: ['Softban', 'Ban and unban at once to wipe their recent messages.'],
  ban: ['Ban', 'Permanent, or for a number of days.'],
};

const PLAIN = {
  delete: ['Delete only', 'Plain text is deleted and nothing else happens.'],
  punish: ['Punish like other content', 'Plain text triggers the same action.'],
  ignore: ['Leave it alone', 'Plain text is allowed and stays.'],
};

function actionSummary(s) {
  const days = s.honeypotBanDays ?? 0;
  switch (s.honeypotAction) {
    case 'timeout': return `Timeout for ${fmtDuration(s.honeypotTimeoutHours)}`;
    case 'ban': return days > 0 ? `Ban for ${days} day${days === 1 ? '' : 's'}, then Oscar unbans` : 'Permanent ban';
    case 'softban': return 'Softban';
    case 'kick': return 'Kick';
    default: return 'Delete only';
  }
}

function inviteSummary(s) {
  const inv = s.honeypotInvite;
  if (!inv) return 'None. No link is sent.';
  const stamp = inv.expiresAt ? Math.floor(inv.expiresAt / 1000) : null;
  return `${inv.url}\n${stamp ? `Temporary, expires <t:${stamp}:R>` : 'Permanent, never expires'}` +
    `${inv.maxUses ? `, ${inv.maxUses} use${inv.maxUses === 1 ? '' : 's'}` : ''}` +
    `${inv.createdByOscar && (stamp || inv.maxUses) ? '\nOscar renews it automatically.' : ''}`;
}

function screen(guild, note = null) {
  const s = store.guild(guild.id);
  const logId = s.honeypotLogChannelId || s.logChannelId;

  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`${guild.name || 'This server'} • Honeypot settings`)
    .setDescription('Choose what happens when someone triggers a honeypot channel. Changes apply straight away. Press **Update panel** to refresh the message members see.')
    .addFields(
      { name: 'When content is detected', value: actionSummary(s), inline: true },
      { name: 'Plain text', value: PLAIN[s.honeypotPlainText]?.[0] ?? PLAIN.delete[0], inline: true },
      { name: 'Cleanup', value: `${s.honeypotPurgeMinutes > 0 ? `Last ${s.honeypotPurgeMinutes} min of their messages` : 'Off'}\nBan or softban removes ${s.honeypotBanDeleteDays} day${s.honeypotBanDeleteDays === 1 ? '' : 's'} of messages`, inline: true },
      { name: 'DM warning', value: s.honeypotDm ? `On${s.honeypotDmNote ? `\nNote: ${s.honeypotDmNote.slice(0, 120)}` : ''}` : 'Off', inline: true },
      { name: 'Log channel', value: logId ? `<#${logId}>` : 'Not set', inline: true },
      { name: 'Honeypot channels', value: s.honeypotChannelIds.length ? s.honeypotChannelIds.map((id) => `<#${id}>`).join(' ') : 'None. Use `/safety honeypot setup`.', inline: true },
      { name: 'Appeals', value: s.honeypotAppealChannelId ? `On. Appeals go to <#${s.honeypotAppealChannelId}>. Members get a button in the warning DM.` : 'Off. Choose a channel below to let members appeal.' },
      { name: 'Invite link in the DM', value: inviteSummary(s) },
    );

  const action = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIX}act`)
    .setPlaceholder('What happens when content is detected')
    .addOptions(Object.entries(ACTIONS).map(([value, [label, description]]) =>
      new StringSelectMenuOptionBuilder().setLabel(label).setValue(value).setDescription(description).setDefault(s.honeypotAction === value)));

  const plain = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIX}txt`)
    .setPlaceholder('What happens to plain text messages')
    .addOptions(Object.entries(PLAIN).map(([value, [label, description]]) =>
      new StringSelectMenuOptionBuilder().setLabel(label).setValue(value).setDescription(description).setDefault(s.honeypotPlainText === value)));

  const log = new ChannelSelectMenuBuilder()
    .setCustomId(`${PREFIX}log`)
    .setPlaceholder('Honeypot log channel')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    .setMinValues(0).setMaxValues(1);

  const appealsMenu = new ChannelSelectMenuBuilder()
    .setCustomId(`${PREFIX}appeals`)
    .setPlaceholder('Channel for appeals (clear it to turn appeals off)')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    .setMinValues(0).setMaxValues(1);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}nums`).setLabel('Times and cleanup').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${PREFIX}inv`).setLabel('Invite link').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${PREFIX}dm`).setLabel(s.honeypotDm ? 'DM: on' : 'DM: off').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${PREFIX}note`).setLabel('DM note').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${PREFIX}post`).setLabel('Update panel').setStyle(ButtonStyle.Success),
  );

  return {
    content: note ?? undefined,
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(action),
      new ActionRowBuilder().addComponents(plain),
      new ActionRowBuilder().addComponents(log),
      new ActionRowBuilder().addComponents(appealsMenu),
      buttons,
    ],
    allowedMentions: { parse: [] },
  };
}

// Forms

const field = (id, label, value, { required = true, style = TextInputStyle.Short, max = 10, placeholder } = {}) =>
  new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max)
      .setValue(String(value ?? '')).setPlaceholder(placeholder ?? ''),
  );

const numsForm = (s) => new ModalBuilder().setCustomId(`${PREFIX}numsform`).setTitle('Times and cleanup').addComponents(
  field('hours', 'Timeout length in hours (1 to 672)', s.honeypotTimeoutHours),
  field('purge', 'Delete their last X minutes of messages (0 = off)', s.honeypotPurgeMinutes),
  field('delDays', 'Ban or softban deletes X days of messages (0 to 7)', s.honeypotBanDeleteDays),
  field('banDays', 'Ban length in days (0 = permanent)', s.honeypotBanDays),
);

const inviteForm = () => new ModalBuilder().setCustomId(`${PREFIX}invform`).setTitle('Honeypot invite link').addComponents(
  field('link', 'Paste an invite, or leave empty to create one', '', { required: false, max: 100, placeholder: 'https://discord.gg/...' }),
  field('hours', 'New link expires after X hours (0 = permanent)', '0', { required: false }),
  field('uses', 'New link max uses (0 = unlimited)', '0', { required: false }),
  field('clear', 'Type REMOVE to delete the saved link', '', { required: false, max: 6 }),
);

const noteForm = (s) => new ModalBuilder().setCustomId(`${PREFIX}noteform`).setTitle('DM note').addComponents(
  field('text', 'Extra text added to the DM warning', s.honeypotDmNote, { required: false, style: TextInputStyle.Paragraph, max: 500, placeholder: 'For example: appeal in #support' }),
);

function wholeNumber(raw, min, max) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

function parseNums(values) {
  const hours = wholeNumber(values.hours, 1, 672);
  const purge = wholeNumber(values.purge, 0, 60);
  const delDays = wholeNumber(values.delDays, 0, 7);
  const banDays = wholeNumber(values.banDays, 0, 365);

  if (hours === null) return { error: 'Timeout length must be a whole number from 1 to 672 hours.' };
  if (purge === null) return { error: 'Cleanup must be a whole number from 0 to 60 minutes.' };
  if (delDays === null) return { error: 'Days of messages must be a whole number from 0 to 7.' };
  if (banDays === null) return { error: 'Ban length must be a whole number of days from 0 to 365.' };

  return { values: { honeypotTimeoutHours: hours, honeypotPurgeMinutes: purge, honeypotBanDeleteDays: delDays, honeypotBanDays: banDays } };
}

// Keeping the panel members see in step with the settings

async function refreshPanels(guild) {
  const s = store.guild(guild.id);
  let edited = 0;
  let posted = 0;
  let failed = 0;
  let unpinned = 0;

  for (const channelId of s.honeypotChannelIds) {
    const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased?.()) { failed += 1; continue; }

    const payload = buildPanel(s, guild.name || 'this server');
    const messageId = s.honeypotPanels?.[channelId];

    try {
      const old = messageId ? await channel.messages.fetch(messageId).catch(() => null) : null;

      let panel = old;

      if (old?.editable) {
        await old.edit(payload);
        edited += 1;
      } else {
        panel = await channel.send(payload);
        s.honeypotPanels = { ...(s.honeypotPanels ?? {}), [channelId]: panel.id };
        posted += 1;
      }

      // A panel that was unpinned by hand, or could not be pinned last time, is pinned again here.
      if (!(await pinPanel(panel)).ok) unpinned += 1;
    } catch {
      failed += 1;
    }
  }

  store.save();
  return { edited, posted, failed, unpinned };
}

async function audit(interaction, text) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('Honeypot settings changed')
    .setDescription(`${interaction.user} ${text}`);
  await sendHoneypotLog(interaction.guild, embed).catch(() => {});
}

// Handling

async function open(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply(ephemeral('You need the Manage Server permission to change honeypot settings.'));
  }
  return interaction.reply({ ...screen(interaction.guild), flags: MessageFlags.Ephemeral });
}

async function handle(interaction) {
  if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply(ephemeral('You need the Manage Server permission to change honeypot settings.'));
  }

  const action = interaction.customId.slice(PREFIX.length);
  const guild = interaction.guild;
  const s = store.guild(guild.id);
  const redraw = (note) => ((interaction.isMessageComponent?.() || interaction.isFromMessage?.()) ? interaction.update(screen(guild, note)) : interaction.reply({ ...screen(guild, note), flags: MessageFlags.Ephemeral }));

  switch (action) {
    case 'act': {
      s.honeypotAction = interaction.values[0];
      store.save();
      await audit(interaction, `set the honeypot action to **${actionSummary(s)}**.`);
      return redraw('Saved. Press Update panel to refresh the message in the honeypot channels.');
    }
    case 'txt': {
      s.honeypotPlainText = interaction.values[0];
      store.save();
      await audit(interaction, `set plain text in honeypot channels to **${PLAIN[s.honeypotPlainText][0]}**.`);
      return redraw('Saved. Press Update panel to refresh the message in the honeypot channels.');
    }
    case 'log': {
      s.honeypotLogChannelId = interaction.values[0] ?? null;
      store.save();
      return redraw(s.honeypotLogChannelId ? 'Honeypot events will be logged there.' : 'Honeypot events will use the normal log channel.');
    }
    case 'appeals': {
      s.honeypotAppealChannelId = interaction.values[0] ?? null;
      store.save();
      await audit(interaction, s.honeypotAppealChannelId ? `turned honeypot appeals on, in <#${s.honeypotAppealChannelId}>.` : 'turned honeypot appeals off.');
      return redraw(s.honeypotAppealChannelId ? 'Appeals are on. Members get a button in the warning DM.' : 'Appeals are off.');
    }
    case 'dm': {
      s.honeypotDm = !s.honeypotDm;
      store.save();
      await audit(interaction, `turned the honeypot DM warning **${s.honeypotDm ? 'on' : 'off'}**.`);
      return redraw();
    }
    case 'nums': return interaction.showModal(numsForm(s));
    case 'inv': return interaction.showModal(inviteForm());
    case 'note': return interaction.showModal(noteForm(s));
    case 'numsform': {
      const parsed = parseNums({
        hours: interaction.fields.getTextInputValue('hours'),
        purge: interaction.fields.getTextInputValue('purge'),
        delDays: interaction.fields.getTextInputValue('delDays'),
        banDays: interaction.fields.getTextInputValue('banDays'),
      });
      if (parsed.error) return interaction.reply(ephemeral(parsed.error));
      Object.assign(s, parsed.values);
      store.save();
      await audit(interaction, 'changed the honeypot times and cleanup.');
      return redraw('Saved. Press Update panel to refresh the message in the honeypot channels.');
    }
    case 'noteform': {
      s.honeypotDmNote = interaction.fields.getTextInputValue('text').trim().slice(0, 500);
      store.save();
      return redraw(s.honeypotDmNote ? 'DM note saved.' : 'DM note removed.');
    }
    case 'invform': {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const clear = interaction.fields.getTextInputValue('clear').trim().toUpperCase() === 'REMOVE';
      const hours = wholeNumber(interaction.fields.getTextInputValue('hours') || '0', 0, invites.MAX_HOURS);
      const uses = wholeNumber(interaction.fields.getTextInputValue('uses') || '0', 0, 100);

      if (!clear && (hours === null || uses === null)) {
        return interaction.editReply('Expiry must be a whole number of hours (0 to 8760) and max uses a whole number from 0 to 100.');
      }

      const result = await invites.apply(guild, interaction.user, {
        link: interaction.fields.getTextInputValue('link'), hours, maxUses: uses, clear,
      }).catch((error) => ({ ok: false, text: `I could not do that: ${error.message}` }));

      if (result.ok) await audit(interaction, clear ? 'removed the honeypot invite link.' : `set the honeypot invite link. ${invites.describe(result.saved).replace(/\*\*/g, '')}`);
      return interaction.editReply({ content: result.text, allowedMentions: { parse: [] } });
    }
    case 'post': {
      await interaction.deferUpdate();
      const result = await refreshPanels(guild);
      const total = result.edited + result.posted;
      const note = !s.honeypotChannelIds.length ? 'There are no honeypot channels yet. Use /safety honeypot setup.'
        : total ? `Updated the panel in ${total} channel${total === 1 ? '' : 's'}${result.failed ? `, ${result.failed} failed (check my permissions there)` : ''}.${result.unpinned ? ` I could not pin it in ${result.unpinned} of them (I need Pin Messages).` : ''}`
        : 'I could not update the panel. Check that I can view and send messages in the honeypot channels.';
      return interaction.editReply(screen(guild, note));
    }
    default:
      return interaction.reply(ephemeral('That option is no longer available.'));
  }
}

module.exports = { PREFIX, screen, open, handle, parseNums, refreshPanels, ACTIONS, PLAIN };
