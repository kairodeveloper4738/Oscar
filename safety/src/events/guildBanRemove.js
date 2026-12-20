const verification = require('../modules/verification');

module.exports = {
  name: 'guildBanRemove',
  execute(ban) {
    verification.onBan(ban.guild.id, ban.user.id, false);
  },
};
