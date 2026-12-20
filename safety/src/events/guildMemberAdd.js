const { serverName } = require('../utils/branding');
const store = require('../utils/store');
const { embed, sendLog } = require('../utils/logger');
const antiraid = require('../modules/antiraid');
const verification = require('../modules/verification');

module.exports = {
  name: 'guildMemberAdd',
  async execute(member) {
    const s = store.guild(member.guild.id);
    const now = Date.now();
    const ageDays = (now - member.user.createdTimestamp) / 86400000;

    if (s.logJoins) {
      sendLog(
        member.guild,
        embed('Member joined', `${member.user} (${member.id})\n**Account age:** ${ageDays.toFixed(1)} day(s)`, 'green')
      );
    }

    // Bots are checked by anti-nuke (unauthorized bot blocking), not here
    if (member.user.bot) return;

    if (s.minAccountAgeDays > 0 && ageDays < s.minAccountAgeDays) {
      await member.user
        .send(`Your account is too new to join **${serverName(member.guild)}**. Try again later.`)
        .catch(() => {});
      const kicked = await member.kick('Oscar: account too new').then(() => true).catch(() => false);
      sendLog(
        member.guild,
        embed('New account blocked', `${member.user} (${member.id})\nAge: ${ageDays.toFixed(1)}d (min ${s.minAccountAgeDays}d)\nKicked: ${kicked}`, 'red')
      );
      return;
    }

    await antiraid.trackJoin(member);
    await verification.onJoin(member).catch(err => console.error('verification join error:', err));
  },
};
