const { ChannelType, EmbedBuilder, MessageFlags} = require('discord.js');
const store = require('../../utils/store');
const { buildPanel, fmtDuration } = require('./ui');
const { e, missingApplicationEmojis, setupInstructions } = require('../../utils/emojis');
const settings = require('./settings');
const invites = require('./invite');
const { pinPanel } = require('./pin');
const ACTION_NAMES = { delete: 'Delete only', timeout: 'Timeout', kick: 'Kick', softban: 'Softban', ban: 'Ban' };

// Adds the "honeypot" subcommand group to /safety
function addGroup(builder) {
  return builder.addSubcommandGroup((g) =>
    g
      .setName('honeypot')
      .setDescription('Honeypot channels that catch compromised accounts and raid bots')
      .addSubcommand((s) =>
        s
          .setName('setup')
          .setDescription('Make a channel a honeypot and post the safety panel in it')
          .addChannelOption((o) =>
            o.setName('channel').setDescription('Honeypot channel').addChannelTypes(ChannelType.GuildText).setRequired(true),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('remove')
          .setDescription('Stop treating a channel as a honeypot')
          .addChannelOption((o) =>
            o.setName('channel').setDescription('Channel to remove').addChannelTypes(ChannelType.GuildText).setRequired(true),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('timeout')
          .setDescription('Set how long flagged users are muted (hours)')
          .addIntegerOption((o) =>
            o.setName('hours').setDescription('1-672 hours (default 24)').setMinValue(1).setMaxValue(672).setRequired(true),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('purge')
          .setDescription("Set how many minutes of the flagged user's messages get deleted")
          .addIntegerOption((o) =>
            o.setName('minutes').setDescription('1-60 minutes (default 10)').setMinValue(1).setMaxValue(60).setRequired(true),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('logchannel')
          .setDescription('Send honeypot events to their own channel (leave empty to use the normal log channel)')
          .addChannelOption((o) =>
            o.setName('channel').setDescription('Log channel').addChannelTypes(ChannelType.GuildText).setRequired(false),
          ),
      )
      .addSubcommand((s) => s.setName('status').setDescription('Show current honeypot settings'))
      .addSubcommand((s) => s.setName('settings').setDescription('Open the honeypot settings panel: action, plain text, cleanup, DM and invite link'))
      .addSubcommand((s) =>
        s
          .setName('invite')
          .setDescription('Set the invite link sent in the DM to members who are kicked, softbanned or temporarily banned')
          .addStringOption((o) => o.setName('link').setDescription('Paste an invite link. Leave empty to have Oscar create one').setRequired(false))
          .addIntegerOption((o) => o.setName('expires_hours').setDescription('For a link Oscar creates: expires after this many hours (0 = permanent)').setMinValue(0).setMaxValue(8760).setRequired(false))
          .addIntegerOption((o) => o.setName('max_uses').setDescription('For a link Oscar creates: how many people can use it (0 = unlimited)').setMinValue(0).setMaxValue(100).setRequired(false))
          .addBooleanOption((o) => o.setName('remove').setDescription('Remove the saved invite instead').setRequired(false)),
      ),
  );
}

const logTarget = (s) => s.honeypotLogChannelId || s.logChannelId;

async function execute(i) {
  const s = store.guild(i.guildId);
  const sub = i.options.getSubcommand();

  if (sub === 'setup') {
    const channel = i.options.getChannel('channel');
    if (!s.honeypotChannelIds.includes(channel.id)) s.honeypotChannelIds.push(channel.id);
    store.save();

    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let pinned;
    try {
      const sent = await channel.send(buildPanel(s, i.guild.name || 'this server'));
      s.honeypotPanels = { ...(s.honeypotPanels ?? {}), [channel.id]: sent.id };
      store.save();
      pinned = await pinPanel(sent);
    } catch (e) {
      return i.editReply(`I couldn't post in ${channel}. Give me **View Channel** + **Send Messages**.\n\`${e.message}\``);
    }
    return i.editReply(
      `${channel} is now a honeypot.\n` +
        (pinned.ok ? 'The panel is pinned in the channel.\n' : `The panel is posted but not pinned: ${pinned.reason}\n`) +
        `Log channel: ${logTarget(s) ? `<#${logTarget(s)}>` : '**not set** (use `/safety honeypot logchannel` or `/safety logchannel`)'}\n` +
        `Mute: **${fmtDuration(s.honeypotTimeoutHours)}** | Purge: **last ${s.honeypotPurgeMinutes} min** of their messages` +
        (missingApplicationEmojis().length ? `\n\n${setupInstructions(missingApplicationEmojis())}` : ''),
    );
  }

  if (sub === 'remove') {
    const channel = i.options.getChannel('channel');
    s.honeypotChannelIds = s.honeypotChannelIds.filter((id) => id !== channel.id);
    store.save();
    return i.reply({ content: `${channel} is no longer a honeypot.`, flags: MessageFlags.Ephemeral });
  }

  if (sub === 'timeout') {
    s.honeypotTimeoutHours = i.options.getInteger('hours');
    store.save();
    return i.reply({
      content: `Flagged users will be muted for **${fmtDuration(s.honeypotTimeoutHours)}**. Run \`/safety honeypot setup\` again to refresh the panel text.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'purge') {
    s.honeypotPurgeMinutes = i.options.getInteger('minutes');
    store.save();
    return i.reply({
      content: `Flagged users' messages from the last **${s.honeypotPurgeMinutes} minutes** will be deleted. Run \`/safety honeypot setup\` again to refresh the panel text.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'logchannel') {
    const channel = i.options.getChannel('channel');
    s.honeypotLogChannelId = channel ? channel.id : null;
    store.save();
    return i.reply({
      content: channel
        ? `Honeypot events will be logged in ${channel}.`
        : 'Honeypot events will go to the normal log channel.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'settings') return settings.open(i);

  if (sub === 'invite') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await invites.apply(i.guild, i.user, {
      link: i.options.getString('link') ?? '',
      hours: i.options.getInteger('expires_hours') ?? 0,
      maxUses: i.options.getInteger('max_uses') ?? 0,
      clear: i.options.getBoolean('remove') ?? false,
    }).catch((error) => ({ ok: false, text: `I could not do that: ${error.message}` }));
    return i.editReply({ content: result.text, allowedMentions: { parse: [] } });
  }

  if (sub === 'status') {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`${e('hp_trap')} ${i.guild.name || 'this server'} • Honeypot`)
      .addFields(
        { name: 'Honeypot channels', value: s.honeypotChannelIds.length ? s.honeypotChannelIds.map((id) => `<#${id}>`).join('\n') : 'None' },
        { name: 'Log channel', value: logTarget(s) ? `<#${logTarget(s)}>` : 'Not set', inline: true },
        { name: 'Action', value: ACTION_NAMES[s.honeypotAction] ?? 'Timeout', inline: true },
        { name: 'Plain text', value: { delete: 'Deleted, no punishment', punish: 'Punished like other content', ignore: 'Left alone' }[s.honeypotPlainText] ?? 'Deleted, no punishment', inline: true },
        { name: 'Mute length', value: fmtDuration(s.honeypotTimeoutHours), inline: true },
        { name: 'Purge window', value: s.honeypotPurgeMinutes > 0 ? `last ${s.honeypotPurgeMinutes} min` : 'off', inline: true },
        { name: 'Invite link', value: s.honeypotInvite ? `${s.honeypotInvite.url} (${s.honeypotInvite.expiresAt ? 'temporary' : 'permanent'})` : 'None', inline: true },
      )
      
    return i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }
}

module.exports = { addGroup, execute };
