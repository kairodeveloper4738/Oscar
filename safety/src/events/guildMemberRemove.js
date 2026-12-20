const store = require('../utils/store');
const { embed, sendLog } = require('../utils/logger');
const verification = require('../modules/verification');

module.exports = {
  name: 'guildMemberRemove',
  execute(member) {
    verification.onLeave(member);
    if (!store.guild(member.guild.id).logLeaves) return;
    sendLog(member.guild, embed('Member left', `${member.user?.tag ?? 'Unknown'} (${member.id})`, 'grey'));
  },
};
