const antinuke = require('../modules/antinuke');

// Keeps a copy of every deleted channel for a few minutes so anti-nuke can rebuild it.
module.exports = {
  name: 'channelDelete',
  execute(channel) {
    if (!channel.guild) return;
    antinuke.snapshotChannel(channel);
  },
};
