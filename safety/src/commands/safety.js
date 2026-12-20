const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, ActionRowBuilder, ChannelSelectMenuBuilder, MessageFlags } = require('discord.js');
const store = require('../utils/store');
const { embed, sendLog } = require('../utils/logger');
const honeypot = require('../modules/honeypot/commands');
const antiraid = require('../modules/antiraid');

const FEATURES = {
  antiLink: 'Block links',
  antiInvite: 'Block Discord invites',
  antiSpam: 'Message flood protection',
  antiMention: 'Mention limit (per minute)',
  antiGif: 'GIF limit (per minute)',
  antiSticker: 'Sticker limit (per minute)',
  antiAttachment: 'Attachment limit (per minute)',
  antiDuplicate: 'Same / similar message detection',
  antiEmoji: 'Emoji spam limit (per minute)',
  antiCaps: 'Excessive capital letters',
  antiScam: 'Scam phrase detection',
  antiRaid: 'Raid protection',
  raidPauseInvites: 'Pause invites during raid mode',
  raidAutoLockdown: 'Auto-lock channels during raid mode',
  antiNuke: 'Anti-nuke (mass delete/ban/kick + auto-restore)',
  antiBotAdd: 'Block bots added by untrusted users',
  antiDangerousPerms: 'Block admin-level permission grants by untrusted users',
  logJoins: 'Log members joining',
  logLeaves: 'Log members leaving',
  logMessages: 'Log message edits and deletes',
  logRoles: 'Log roles given and taken',
};

const SETTINGS = {
  dupSimilarity: 'How similar (50-100 %) counts as "similar"',
  capsPercent: 'Capital letters (50-100 %) that count as shouting',
  capsMinLetters: 'Minimum letters before the caps check applies',
  raidJoins: 'Joins that trigger raid mode',
  raidWindowSec: 'Raid window (seconds)',
  raidModeMinutes: 'Raid mode length (minutes)',
  raidTimeoutMinutes: 'Raid joiner timeout (minutes)',
  minAccountAgeDays: 'Minimum account age in days (0 = off)',
  timeoutMinutes: 'Scam-phrase timeout length (minutes)',
  nukeLimit: 'Anti-nuke: destructive actions allowed per window',
  nukeWindowSec: 'Anti-nuke window (seconds)',
};

// Only the server owner can change these (a hacked admin must not be able to switch the protection off).
const OWNER_ONLY_FEATURES = ['antiNuke', 'antiBotAdd', 'antiDangerousPerms'];
const OWNER_ONLY_SETTINGS = ['nukeLimit', 'nukeWindowSec'];

// Rate rules, editable with /safety limit. "extra" = how the stored number relates to "allowed":
// mentions/GIFs/stickers/attachments store the allowed amount; duplicates/flood store the amount that triggers (allowed + 1).
const RULES = {
  mentions: { label: 'Mentions', max: 'mentionMax', win: 'mentionWindowSec', to: 'mentionTimeoutSec', extra: 0, min: 0 },
  gifs: { label: 'GIFs', max: 'gifMax', win: 'gifWindowSec', to: 'gifTimeoutSec', extra: 0, min: 0 },
  stickers: { label: 'Stickers', max: 'stickerMax', win: 'stickerWindowSec', to: 'stickerTimeoutSec', extra: 0, min: 0 },
  emojis: { label: 'Emojis', max: 'emojiMax', win: 'emojiWindowSec', to: 'emojiTimeoutSec', extra: 0, min: 0 },
  attachments: { label: 'Attachments', max: 'attachMax', win: 'attachWindowSec', to: 'attachTimeoutSec', extra: 0, min: 0 },
  duplicates: { label: 'Same/similar messages in a row', max: 'dupMax', win: 'dupWindowSec', to: 'dupTimeoutSec', extra: 1, min: 1 },
  flood: { label: 'Message flood (any messages)', max: 'spamLimit', win: 'spamWindowSec', to: 'spamTimeoutSec', extra: 1, min: 1 },
};
const ruleChoices = Object.entries(RULES).map(([value, r]) => ({ name: r.label, value }));
const dur = sec => (sec % 60 === 0 ? `${sec / 60} min` : `${sec}s`);

const featureChoices = Object.entries(FEATURES).map(([value, name]) => ({ name: name.slice(0, 100), value }));
const settingChoices = Object.entries(SETTINGS).map(([value, name]) => ({ name: name.slice(0, 100), value }));
const ALLOW_TYPES = {
  links: 'links',
  gifs: 'GIFs',
  stickers: 'stickers',
  attachments: 'attachments (images/files)',
  invites: 'Discord invites',
};
const allowChoices = [...Object.entries(ALLOW_TYPES).map(([value, name]) => ({ name, value })), { name: 'everything above', value: 'all' }];
const AUTOMOD_KEYS = ['antiLink', 'antiInvite', 'antiSpam', 'antiMention', 'antiGif', 'antiSticker', 'antiAttachment', 'antiDuplicate', 'antiEmoji', 'antiCaps', 'antiScam', 'antiRaid'];
const PRESETS = {
  light: ['antiInvite', 'antiScam'],
  standard: ['antiInvite', 'antiScam', 'antiLink', 'antiSpam', 'antiMention', 'antiGif', 'antiSticker', 'antiAttachment', 'antiDuplicate', 'antiEmoji', 'antiRaid'],
  strict: AUTOMOD_KEYS,
};
const presetChoices = [
  { name: 'Off (pause all auto-mod)', value: 'off' },
  { name: 'Light (invites and scams)', value: 'light' },
  { name: 'Standard (adds links, spam, mentions, media, repeats, emoji, raids)', value: 'standard' },
  { name: 'Strict (everything, including caps)', value: 'strict' },
];
const addRemove = [{ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }];

const builder = new SlashCommandBuilder()
  .setName('safety')
  .setDescription('Configure server protection settings')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(s => s.setName('servername').setDescription('Set the server name used in Oscar messages')
    .addStringOption(o => o.setName('servername').setDescription('Your server name').setMinLength(1).setMaxLength(80).setRequired(true)))
  .addSubcommand(s => s.setName('status').setDescription('Show current settings'))
  .addSubcommand(s =>
    s.setName('master').setDescription('Turn all auto-mod on or off without losing the individual settings')
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))
  .addSubcommand(s =>
    s.setName('preset').setDescription('Switch a group of auto-mod rules on in one go, or pause everything')
      .addStringOption(o => o.setName('level').setDescription('How much to enable').setRequired(true).addChoices(...presetChoices)))
  .addSubcommand(s =>
    s.setName('enforcechannels').setDescription('Run auto-mod only in the channels you pick (empty list = every channel)')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...addRemove, { name: 'clear (every channel)', value: 'clear' })))
  .addSubcommand(s =>
    s.setName('toggle').setDescription('Turn a protection on or off')
      .addStringOption(o => o.setName('feature').setDescription('Feature').setRequired(true).addChoices(...featureChoices))
      .addBooleanOption(o => o.setName('enabled').setDescription('On or off').setRequired(true)))
  .addSubcommand(s =>
    s.setName('limit').setDescription('Set how many mentions/GIFs/stickers/attachments/repeats/messages are allowed, and in how long')
      .addStringOption(o => o.setName('rule').setDescription('Which rule').setRequired(true).addChoices(...ruleChoices))
      .addIntegerOption(o => o.setName('allowed').setDescription('How many are allowed. One more than this = timeout').setMinValue(0).setMaxValue(1000).setRequired(true))
      .addIntegerOption(o => o.setName('seconds').setDescription('Within how many seconds (60 = 1 minute). Leave empty to keep the current one').setMinValue(1).setMaxValue(86400))
      .addIntegerOption(o => o.setName('timeout').setDescription('Timeout in seconds when it is exceeded (60 = 1 minute). Leave empty to keep the current one').setMinValue(1).setMaxValue(2419200)))
  .addSubcommand(s =>
    s.setName('set').setDescription('Change a threshold')
      .addStringOption(o => o.setName('setting').setDescription('Setting').setRequired(true).addChoices(...settingChoices))
      .addIntegerOption(o => o.setName('value').setDescription('New value').setMinValue(0).setMaxValue(10000).setRequired(true)))
  .addSubcommand(s =>
    s.setName('logchannel').setDescription('Set the log channel')
      .addChannelOption(o => o.setName('channel').setDescription('Log channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand(s =>
    s.setName('eventlogchannel').setDescription('Set a separate channel for message delete / bulk delete / role logs (optional)')
      .addChannelOption(o => o.setName('channel').setDescription('Channel (leave empty to use the normal log channel)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand(s =>
    s.setName('domain').setDescription('Allow or remove a link domain')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...addRemove))
      .addStringOption(o => o.setName('domain').setDescription('e.g. youtube.com').setRequired(true)))
  .addSubcommand(s =>
    s.setName('exemptrole').setDescription('Exempt a role from auto-mod')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...addRemove))
      .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
  .addSubcommand(s =>
    s.setName('exemptchannel').setDescription('Exempt channels from auto-mod')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...addRemove)))
  .addSubcommand(s =>
    s.setName('channelallow').setDescription('Allow links, GIFs, stickers, attachments or invites in several channels at once')
      .addStringOption(o => o.setName('type').setDescription('What to allow').setRequired(true).addChoices(...allowChoices))
      .addBooleanOption(o => o.setName('enabled').setDescription('Allow (true) or go back to the normal rules (false)').setRequired(true)))
  .addSubcommand(s =>
    s.setName('trust').setDescription('(Owner only) Trust a user so anti-nuke ignores them')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...addRemove))
      .addUserOption(o => o.setName('user').setDescription('User').setRequired(true)))
  .addSubcommand(s =>
    s.setName('nukeaction').setDescription('(Owner only) What happens to someone who triggers anti-nuke')
      .addStringOption(o => o.setName('type').setDescription('Punishment').setRequired(true)
        .addChoices({ name: 'strip roles + 28d timeout', value: 'strip' }, { name: 'kick', value: 'kick' }, { name: 'ban', value: 'ban' })))
  .addSubcommand(s =>
    s.setName('raidaction').setDescription('What happens to people who join during raid mode')
      .addStringOption(o => o.setName('type').setDescription('Action').setRequired(true)
        .addChoices({ name: 'timeout', value: 'timeout' }, { name: 'kick', value: 'kick' }, { name: 'ban', value: 'ban' })))
  .addSubcommand(s =>
    s.setName('raid').setDescription('Turn raid mode on or off manually')
      .addStringOption(o => o.setName('mode').setDescription('Mode').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })))
  .addSubcommand(s => s.setName('lockdown').setDescription('Stop @everyone from sending messages in all text channels'))
  .addSubcommand(s => s.setName('unlock').setDescription('End the lockdown and restore channel permissions'));

honeypot.addGroup(builder);

const ms = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral });

const PICKER = 'oscar_chsel';
const pickerTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum];
const mentions = ids => ids.map(id => `<#${id}>`).join(' ');

// Channel picker shown after /safety channelallow and /safety exemptchannel.
// The settings are packed into the custom id; the invoking user's id goes last.
const picker = (i, parts, content) => i.reply({
  content,
  components: [new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId([PICKER, ...parts, i.user.id].join(':'))
      .setPlaceholder('Select channels')
      .setChannelTypes(pickerTypes)
      .setMinValues(1)
      .setMaxValues(25))],
  flags: MessageFlags.Ephemeral,
});

module.exports = {
  data: builder,

  async handleChannelSelect(i) {
    const parts = i.customId.split(':');
    const kind = parts[1];
    if (i.user.id !== parts[parts.length - 1]) return ms(i, 'This menu belongs to someone else.');
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return i.update({ content: 'You need the Manage Server permission to change this.', components: [] });
    }

    const s = store.guild(i.guild.id);
    const ids = i.values;
    const list = mentions(ids);

    if (kind === 'allow') {
      const [, , type, state] = parts;
      const on = state === 'on';
      if (type !== 'all' && !ALLOW_TYPES[type]) return i.update({ content: 'That option is no longer available.', components: [] });
      const types = type === 'all' ? Object.keys(ALLOW_TYPES) : [type];
      for (const id of ids) {
        const set = new Set(s.channelAllow[id] || []);
        for (const t of types) on ? set.add(t) : set.delete(t);
        if (set.size) s.channelAllow[id] = [...set];
        else delete s.channelAllow[id];
      }
      store.save();
      const what = type === 'all' ? 'everything' : ALLOW_TYPES[type];
      sendLog(i.guild, embed('Channel allowance changed', `${on ? 'Allowed' : 'Removed'} **${what}** in ${list} by ${i.user}`, 'blue'));
      return i.update({ content: `${on ? 'Allowed' : 'Removed'} **${what}** in ${list}. This applies to normal members and never overrides honeypot channels.`, components: [] });
    }

    if (kind === 'exempt') {
      const add = parts[2] === 'add';
      s.exemptChannelIds = s.exemptChannelIds.filter(x => !ids.includes(x));
      if (add) s.exemptChannelIds.push(...ids);
      store.save();
      return i.update({ content: `${add ? 'Exempted' : 'Un-exempted'} ${list}.`, components: [] });
    }

    if (kind === 'enforce') {
      const add = parts[2] === 'add';
      s.enforceChannelIds = s.enforceChannelIds.filter(x => !ids.includes(x));
      if (add) s.enforceChannelIds.push(...ids);
      store.save();
      return i.update({
        content: s.enforceChannelIds.length
          ? `Auto-mod runs only in ${mentions(s.enforceChannelIds)}.`
          : 'Auto-mod now runs in every channel (except the exempt ones).',
        components: [],
      });
    }

    return i.update({ content: 'That menu has expired.', components: [] });
  },

  async execute(i) {
    if (i.options.getSubcommandGroup(false) === 'honeypot') return honeypot.execute(i);

    const s = store.guild(i.guild.id);
    const sub = i.options.getSubcommand();
    const isOwner = i.user.id === i.guild.ownerId;

    if (sub === 'servername') {
      const name = i.options.getString('servername', true).trim();
      if (!name || name.length > 80) return ms(i, 'Enter a server name between 1 and 80 characters.');
      s.serverName = name;
      store.save();
      return ms(i, `Server name set to **${name}**. Oscar will use it in server-specific safety messages.`);
    }

    if (sub === 'status') {
      const on = k => (s[k] ? 'ON' : 'OFF');
      const list = keys => keys.map(k => `${FEATURES[k]}: **${on(k)}**`).join('\n');
      const vals = keys => keys.map(k => `${SETTINGS[k]}: **${s[k]}**`).join('\n');
      const scope = s.enforceChannelIds.length ? `only in ${s.enforceChannelIds.map(c => `<#${c}>`).join(' ')}` : 'every channel';
      const e = embed(`${s.serverName || i.guild.name} • Safety`, `Auto-mod master switch: **${on('protection')}** (${scope}). Members with Manage Server are always exempt.`, s.protection ? 'blue' : 'grey').addFields(
        { name: 'Auto-mod', value: list(['antiLink', 'antiInvite', 'antiSpam', 'antiMention', 'antiGif', 'antiSticker', 'antiAttachment', 'antiDuplicate', 'antiEmoji', 'antiCaps', 'antiScam']) },
        { name: 'Rate limits (/safety limit)', value: Object.values(RULES).map(r => `${r.label}: **${s[r.max] - r.extra} allowed** per **${dur(s[r.win])}** -> timeout **${dur(s[r.to])}**`).join('\n') + `\nSimilarity for repeats: **${s.dupSimilarity}%**` },
        { name: 'Anti-raid', value: list(['antiRaid', 'raidPauseInvites', 'raidAutoLockdown']) + '\n' + vals(['raidJoins', 'raidWindowSec', 'raidModeMinutes', 'raidTimeoutMinutes', 'minAccountAgeDays']) + `\nJoiner action: **${s.raidAction}**\nLockdown: **${s.lockdownSaved ? 'ACTIVE' : 'off'}** | Raid mode: **${antiraid.isRaid(i.guild.id) ? 'ACTIVE' : 'off'}**` },
        { name: 'Anti-nuke', value: list(['antiNuke', 'antiBotAdd', 'antiDangerousPerms']) + '\n' + vals(['nukeLimit', 'nukeWindowSec']) + `\nPunishment: **${s.nukePunishment}**\nTrusted: ${s.trustedIds.map(u => `<@${u}>`).join(' ') || 'none (only the server owner)'}` },
        {
          name: 'Other',
          value:
            `**Server name:** ${s.serverName || i.guild.name}\n` +
            `**Log channel:** ${s.logChannelId ? `<#${s.logChannelId}>` : 'not set'}\n` +
            `**Allowed domains:** ${s.whitelistedDomains.join(', ') || 'none'}\n` +
            `**Exempt roles:** ${s.exemptRoleIds.map(r => `<@&${r}>`).join(' ') || 'none'}\n` +
            `**Channel allowances:** ${Object.entries(s.channelAllow).map(([c, t]) => `<#${c}>: ${t.join(', ')}`).join(' | ') || 'none'} (/safety channelallow)\n` +
            `**Exempt channels:** ${s.exemptChannelIds.map(c => `<#${c}>`).join(' ') || 'none'}\n` +
            `**Honeypot channels:** ${s.honeypotChannelIds.map(c => `<#${c}>`).join(' ') || 'none'} (manage with /safety honeypot)\n` +
            `**Event logs:** joins ${on('logJoins')}, leaves ${on('logLeaves')}, messages ${on('logMessages')}, roles ${on('logRoles')} -> ${s.eventLogChannelId ? `<#${s.eventLogChannelId}>` : s.logChannelId ? `<#${s.logChannelId}>` : 'no channel set'}`,
        }
      );
      return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'master') {
      s.protection = i.options.getBoolean('enabled');
      store.save();
      sendLog(i.guild, embed('Auto-mod switched', `Auto-mod is now **${s.protection ? 'ON' : 'OFF'}** by ${i.user}`, 'blue'));
      const active = AUTOMOD_KEYS.filter(k => s[k]).length;
      return ms(i, s.protection
        ? `Auto-mod is **ON** with ${active} rule${active === 1 ? '' : 's'} enabled. Use /safety status to review them, or /safety preset to pick a group.`
        : 'Auto-mod is **OFF**. Your individual settings are kept for when you turn it back on.');
    }

    if (sub === 'preset') {
      const level = i.options.getString('level');
      if (level === 'off') {
        s.protection = false;
      } else {
        for (const k of AUTOMOD_KEYS) s[k] = PRESETS[level].includes(k);
        s.protection = true;
      }
      store.save();
      sendLog(i.guild, embed('Auto-mod preset', `Preset **${level}** applied by ${i.user}`, 'blue'));
      return ms(i, level === 'off'
        ? 'Auto-mod is **OFF**. Your rule settings are unchanged.'
        : `Preset **${level}** applied and auto-mod is **ON**. Rules enabled: ${PRESETS[level].map(k => FEATURES[k]).join(', ')}.`);
    }

    if (sub === 'enforcechannels') {
      const action = i.options.getString('action');
      if (action === 'clear') {
        s.enforceChannelIds = [];
        store.save();
        return ms(i, 'Auto-mod now runs in **every channel** (except the exempt ones).');
      }
      return picker(i, ['enforce', action], action === 'add'
        ? 'Pick the channels where auto-mod should run. Everywhere else it stays quiet.'
        : 'Pick the channels to take off the list.');
    }

    if (sub === 'toggle') {
      const f = i.options.getString('feature');
      if (OWNER_ONLY_FEATURES.includes(f) && !isOwner) return ms(i, 'Only the **server owner** can change the anti-nuke protections.');
      s[f] = i.options.getBoolean('enabled');
      store.save();
      sendLog(i.guild, embed('Setting changed', `${FEATURES[f]} -> **${s[f] ? 'ON' : 'OFF'}** by ${i.user}`, 'blue'));
      return ms(i, `${FEATURES[f]} is now **${s[f] ? 'ON' : 'OFF'}**.`);
    }

    if (sub === 'limit') {
      const key = i.options.getString('rule');
      const r = RULES[key];
      const allowed = i.options.getInteger('allowed');
      if (allowed < r.min) return ms(i, `For **${r.label}** the allowed amount must be at least ${r.min}.`);
      const secs = i.options.getInteger('seconds');
      const to = i.options.getInteger('timeout');
      s[r.max] = allowed + r.extra;
      if (secs) s[r.win] = secs;
      if (to) s[r.to] = to;
      store.save();
      const text = `**${r.label}:** ${allowed} allowed per ${dur(s[r.win])}; going over = timeout ${dur(s[r.to])}.`;
      sendLog(i.guild, embed('Limit changed', `${text}\nChanged by ${i.user}`, 'blue'));
      return ms(i, text);
    }

    if (sub === 'set') {
      const k = i.options.getString('setting');
      const v = i.options.getInteger('value');
      if (OWNER_ONLY_SETTINGS.includes(k) && !isOwner) return ms(i, 'Only the **server owner** can change the anti-nuke thresholds.');
      if (k !== 'minAccountAgeDays' && v < 1) return ms(i, 'Value must be at least 1.');
      if (k === 'dupSimilarity' && (v < 50 || v > 100)) return ms(i, 'Similarity must be between 50 and 100.');
      if (k === 'capsPercent' && (v < 50 || v > 100)) return ms(i, 'Percentage must be between 50 and 100.');
      if (k === 'raidTimeoutMinutes' && v > 40000) return ms(i, 'Timeouts can be at most 28 days (40320 minutes).');
      s[k] = v;
      store.save();
      sendLog(i.guild, embed('Setting changed', `${SETTINGS[k]} -> **${v}** by ${i.user}`, 'blue'));
      return ms(i, `${SETTINGS[k]} set to **${v}**.`);
    }

    if (sub === 'logchannel') {
      const ch = i.options.getChannel('channel');
      s.logChannelId = ch.id;
      store.save();
      return ms(i, `Logs will be sent to ${ch}.`);
    }

    if (sub === 'eventlogchannel') {
      const ch = i.options.getChannel('channel');
      s.eventLogChannelId = ch ? ch.id : null;
      store.save();
      return ms(i, ch ? `Message delete, bulk delete and role logs will go to ${ch}.` : 'Event logs will use the normal log channel again.');
    }

    if (sub === 'domain') {
      const d = i.options.getString('domain').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      const add = i.options.getString('action') === 'add';
      s.whitelistedDomains = s.whitelistedDomains.filter(x => x !== d);
      if (add) s.whitelistedDomains.push(d);
      store.save();
      return ms(i, `${add ? 'Allowed' : 'Removed'} \`${d}\`.`);
    }

    if (sub === 'exemptrole') {
      const r = i.options.getRole('role');
      const add = i.options.getString('action') === 'add';
      s.exemptRoleIds = s.exemptRoleIds.filter(x => x !== r.id);
      if (add) s.exemptRoleIds.push(r.id);
      store.save();
      return ms(i, `${add ? 'Exempted' : 'Un-exempted'} ${r}.`);
    }

    if (sub === 'exemptchannel') {
      const add = i.options.getString('action') === 'add';
      return picker(i, ['exempt', add ? 'add' : 'remove'], `Pick the channels to ${add ? 'exempt from' : 'put back under'} auto-mod.`);
    }

    if (sub === 'channelallow') {
      const type = i.options.getString('type');
      const on = i.options.getBoolean('enabled');
      const what = type === 'all' ? 'everything' : ALLOW_TYPES[type];
      return picker(i, ['allow', type, on ? 'on' : 'off'], `Pick the channels where ${what} should be ${on ? 'allowed' : 'back under the normal rules'}.`);
    }

    if (sub === 'trust') {
      if (!isOwner) return ms(i, 'Only the **server owner** can edit the trusted list.');
      const u = i.options.getUser('user');
      const add = i.options.getString('action') === 'add';
      s.trustedIds = s.trustedIds.filter(x => x !== u.id);
      if (add) s.trustedIds.push(u.id);
      store.save();
      sendLog(i.guild, embed('Trusted list changed', `${u} ${add ? 'added to' : 'removed from'} the anti-nuke trusted list by ${i.user}`, 'blue'));
      return ms(i, `${add ? 'Trusted' : 'No longer trusted:'} ${u}. Trusted users are ignored by anti-nuke, bot blocking and permission-grant blocking.`);
    }

    if (sub === 'nukeaction') {
      if (!isOwner) return ms(i, 'Only the **server owner** can change the anti-nuke punishment.');
      s.nukePunishment = i.options.getString('type');
      store.save();
      return ms(i, `Anti-nuke punishment is now **${s.nukePunishment}**. (Bots are always kicked.)`);
    }

    if (sub === 'raidaction') {
      s.raidAction = i.options.getString('type');
      store.save();
      return ms(i, `People joining during raid mode will be **${s.raidAction === 'timeout' ? 'timed out' : s.raidAction === 'kick' ? 'kicked' : 'banned'}**.`);
    }

    if (sub === 'raid') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      if (i.options.getString('mode') === 'on') {
        await antiraid.startRaid(i.guild, `Enabled manually by ${i.user}.`, true);
        return i.editReply('Raid mode is **ON**.');
      }
      const was = await antiraid.stopRaid(i.guild, `Disabled manually by ${i.user}.`);
      return i.editReply(was ? 'Raid mode is **OFF**.' : 'Raid mode was not active.');
    }

    if (sub === 'lockdown') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await antiraid.lockdown(i.guild, `Oscar: lockdown by ${i.user.tag}`);
      if (!r) return i.editReply('A lockdown is already active. Use `/safety unlock` to end it.');
      sendLog(i.guild, embed('Lockdown started', `${r.locked} channel(s) locked by ${i.user}${r.failed ? ` (${r.failed} failed)` : ''}`, 'red'));
      return i.editReply(`Locked **${r.locked}** channel(s)${r.failed ? ` (${r.failed} failed - check my Manage Channels permission)` : ''}. Admins and anyone with an explicit allow in a channel can still talk.`);
    }

    if (sub === 'unlock') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await antiraid.unlock(i.guild, `Oscar: unlock by ${i.user.tag}`);
      if (!r) return i.editReply('There is no active lockdown.');
      sendLog(i.guild, embed('Lockdown ended', `${r.restored} channel(s) restored by ${i.user}`, 'green'));
      return i.editReply(`Restored **${r.restored}** channel(s)${r.failed ? ` (${r.failed} failed)` : ''}.`);
    }
  },
};
