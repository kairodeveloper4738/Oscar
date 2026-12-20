const { serverName } = require('../utils/branding');
const { AuditLogEvent } = require('discord.js');
const antinuke = require('../modules/antinuke');
const store = require('../utils/store');
const { cleanEmbed, sendEventLog, EVENT_COLORS } = require('../utils/logger');

// Role given / role taken logs (uses the audit log, so it also shows who did it)
async function logRoleChange(entry, guild) {
  if (!store.guild(guild.id).logRoles) return;

  const added = [];
  const removed = [];
  for (const c of entry.changes || []) {
    if (c.key === '$add') added.push(...(c.new || []));
    if (c.key === '$remove') removed.push(...(c.new || []));
  }
  if (!added.length && !removed.length) return;

  const targetId = entry.targetId || entry.target?.id;
  if (!targetId) return;
  const executor = entry.executor || (entry.executorId ? await guild.client.users.fetch(entry.executorId).catch(() => null) : null);

  const send = (roles, given) => {
    for (const r of roles) {
      const e = cleanEmbed(
        given ? EVENT_COLORS.roleAdd : EVENT_COLORS.roleRemove,
        executor ? executor.username : serverName(guild),
        executor ? executor.displayAvatarURL() : guild.iconURL(),
        given ? `<@${targetId}> was given the \`${r.name}\` role` : `<@${targetId}> was removed from the \`${r.name}\` role`
      );
      sendEventLog(guild, e);
    }
  };
  send(added, true);
  send(removed, false);
}

module.exports = {
  name: 'guildAuditLogEntryCreate',
  async execute(entry, guild) {
    try {
      await antinuke.handleEntry(entry, guild);
    } catch (e) {
      console.error('anti-nuke error:', e);
    }
    if (entry.action === AuditLogEvent.MemberRoleUpdate) {
      try {
        await logRoleChange(entry, guild);
      } catch (e) {
        console.error('role log error:', e);
      }
    }
  },
};
