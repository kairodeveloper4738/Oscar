const store = require('../utils/store');
const { cleanEmbed, sendEventLog, EVENT_COLORS } = require('../utils/logger');
const honeypot = require('../modules/honeypot');

module.exports = {
  name: 'messageDelete',
  async execute(message) {
    if (!message.guild || message.author?.bot) return;
    if (honeypot.isHoneypotChannel(message.guild.id, message.channelId)) return; // honeypot deletes constantly
    const s = store.guild(message.guild.id);
    if (!s.logMessages) return;
    if (message.channelId === (s.eventLogChannelId || s.logChannelId)) return; // don't log deletes inside the log channel

    const author = message.author;
    const content = message.content ? message.content.slice(0, 1500) : '';
    const files = [...(message.attachments?.values() ?? [])].map(a => a.name).slice(0, 10);

    let body = author
      ? `**Message sent by ${author} deleted in <#${message.channelId}>**`
      : `**Message deleted in <#${message.channelId}>**`;
    body += `\n${content || (files.length ? '' : '*content not cached*')}`;
    if (files.length) body += `\n**Attachments:** ${files.join(', ')}`;

    const e = cleanEmbed(
      EVENT_COLORS.delete,
      author ? author.username : null,
      author ? author.displayAvatarURL() : null,
      body.slice(0, 4000)
    );
    sendEventLog(message.guild, e);
  },
};
