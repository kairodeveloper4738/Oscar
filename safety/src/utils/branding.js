const store = require('./store');

function serverName(guildOrId) {
  const id = typeof guildOrId === 'string' ? guildOrId : guildOrId?.id;
  if (!id) return 'this server';
  const configured = store.guild(id).serverName;
  return configured || (typeof guildOrId === 'object' ? guildOrId?.name : null) || 'this server';
}

module.exports = { serverName };
