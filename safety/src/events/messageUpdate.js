const store = require('../utils/store');
const { embed, sendLog } = require('../utils/logger');
const honeypot = require('../modules/honeypot');

module.exports = {
  name: 'messageUpdate',
  async execute(oldMsg, newMsg) {
    if (!newMsg.guild || newMsg.author?.bot) return;
    // Link embeds often arrive via an edit - the honeypot needs to see those
    if (await honeypot.handleUpdate(newMsg)) return;
    if (oldMsg.content === newMsg.content) return;
    if (!store.guild(newMsg.guild.id).logMessages) return;
    sendLog(
      newMsg.guild,
      embed(
        'Message edited',
        `**Author:** ${newMsg.author} (${newMsg.author.id})\n**Channel:** ${newMsg.channel} [Jump](${newMsg.url})\n**Before:** ${(oldMsg.content || '*not cached*').slice(0, 450)}\n**After:** ${(newMsg.content || '*empty*').slice(0, 450)}`,
        'grey'
      )
    );
  },
};
