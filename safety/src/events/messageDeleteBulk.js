const { serverName } = require('../utils/branding');
const store = require('../utils/store');
const { cleanEmbed, sendEventLog, EVENT_COLORS, AttachmentBuilder } = require('../utils/logger');
const honeypot = require('../modules/honeypot');

module.exports = {
  name: 'messageDeleteBulk',
  async execute(messages, channel) {
    const guild = channel.guild;
    if (!guild) return;
    if (honeypot.isHoneypotChannel(guild.id, channel.id)) return;
    const s = store.guild(guild.id);
    if (!s.logMessages) return;

    const e = cleanEmbed(
      EVENT_COLORS.bulk,
      serverName(guild),
      guild.iconURL(),
      `**Bulk Delete in <#${channel.id}>, ${messages.size} message${messages.size === 1 ? '' : 's'} deleted**`
    );

    // Short text file with whatever was still cached, so staff can see what was deleted
    const lines = [...messages.values()]
      .filter(m => m.content || m.attachments?.size)
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map(m => {
        const when = m.createdAt ? m.createdAt.toISOString() : '?';
        const att = m.attachments?.size ? ` [attachments: ${[...m.attachments.values()].map(a => a.name).join(', ')}]` : '';
        return `[${when}] ${m.author ? m.author.tag : 'Unknown'}: ${m.content || ''}${att}`;
      });
    const files = lines.length ? [new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), { name: 'deleted-messages.txt' })] : [];

    sendEventLog(guild, e, files);
  },
};
