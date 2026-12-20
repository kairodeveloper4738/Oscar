const {
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  AttachmentBuilder, MessageFlags,
} = require('discord.js');
const { embed } = require('../utils/logger');
const persistence = require('../utils/persistence');

const PREFIX = 'oscar_save:';
const allowed = i => i.memberPermissions?.has(PermissionFlagsBits.Administrator);
const kb = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

function panel(notice) {
  const s = persistence.status();
  const last = s.lastSave;
  const e = embed(
    'Protection Backup',
    `${notice ? `${notice}\n\n` : ''}Saves all Safety settings (anti-spam, anti-raid, anti-nuke, honeypot, verification records) to disk and keeps a snapshot you can restore from.`,
    s.persistent ? 'blue' : 'orange',
  ).addFields(
    {
      name: 'Persistent storage',
      value: s.persistent
        ? 'Volume attached. Data survives restarts.'
        : '**No volume detected.** Data resets on every Railway restart. Add a Volume (mount path `/data`) to your Railway service.',
    },
    {
      name: 'Last save',
      value: last ? (last.ok ? `<t:${Math.floor(last.at / 1000)}:R> (${last.reason}) - ${last.files.length} files, ${kb(last.bytes)}` : `Failed: ${last.error}`) : 'Not saved since the bot started.',
    },
    { name: 'Autosave', value: s.autosave ? 'On' : 'Off', inline: true },
    { name: 'Snapshots kept', value: String(s.snapshots), inline: true },
  );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}now`).setLabel('Save Now').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${PREFIX}download`).setLabel('Download Backup').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [e], components: [row] };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('safety-backup')
    .setDescription('Save protection settings and manage backups')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(i) {
    if (!allowed(i)) return i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
    return i.reply({ ...panel(), flags: MessageFlags.Ephemeral });
  },

  // routed from events/interactionCreate.js for oscar_save:* buttons
  async handleButton(i) {
    if (!allowed(i)) return i.reply({ content: 'Only administrators can use this button.', flags: MessageFlags.Ephemeral });
    const action = i.customId.slice(PREFIX.length);

    if (action === 'now') {
      const r = persistence.saveAll(`manual:${i.user.id}`);
      return i.update(panel(r.ok ? `Saved in ${r.ms}ms.` : `Save failed: ${r.error}`));
    }

    if (action === 'download') {
      persistence.saveAll(`download:${i.user.id}`);
      const zip = persistence.buildBackupZip();
      if (!zip) return i.reply({ content: 'Nothing to back up yet.', flags: MessageFlags.Ephemeral });
      return i.reply({
        content: 'Backup attached. Keep it private - it contains your server data (including verification IP records).',
        files: [new AttachmentBuilder(zip, { name: `oscar-backup-${new Date().toISOString().slice(0, 10)}.zip` })],
        flags: MessageFlags.Ephemeral,
      });
    }
    return i.reply({ content: 'Unknown save action.', flags: MessageFlags.Ephemeral });
  },
};
