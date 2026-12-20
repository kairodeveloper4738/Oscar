const { ActivityType } = require('discord.js');
const emojis = require('../utils/emojis');
const persistence = require('../utils/persistence');
const verification = require('../modules/verification');
const web = require('../modules/verification/web');

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    console.log(`Oscar online as ${client.user.tag}`);
    persistence.startAutosave();
    persistence.saveAll('startup');
    await emojis.sync(client);
    web.start(client);
    setInterval(() => verification.sweep(client).catch(err => console.error('verify sweep:', err)), 5 * 60_000).unref();
    client.user.setPresence({
      activities: [{ name: 'server protection', type: ActivityType.Watching }],
      status: 'online',
    });
  },
};
