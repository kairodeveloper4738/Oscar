const verification = require('../modules/verification');

// Remember banned accounts so a new account on the same IP is flagged as likely ban evasion.
module.exports = {
  name: 'guildBanAdd',
  execute(ban) {
    verification.onBan(ban.guild.id, ban.user.id, true);
  },
};
