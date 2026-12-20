const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const store = require('./store');

const COLORS = { red: 0xed4245, orange: 0xf0a232, green: 0x57f287, blue: 0x5865f2, grey: 0x99aab5 };

function embed(title, description, color = 'blue') {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description || null)
    .setColor(COLORS[color] ?? COLORS.blue);
}

async function sendLog(guild, e) {
  const s = store.guild(guild.id);
  if (!s.logChannelId) return;
  const ch = guild.channels.cache.get(s.logChannelId) || (await guild.channels.fetch(s.logChannelId).catch(() => null));
  if (ch && ch.isTextBased()) ch.send({ embeds: [e] }).catch(() => {});
}

// Honeypot events go to their own channel when one is set (/safety honeypot logchannel),
// otherwise to the normal log channel.
async function sendHoneypotLog(guild, e) {
  const s = store.guild(guild.id);
  const id = s.honeypotLogChannelId || s.logChannelId;
  if (!id) return;
  const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  if (ch && ch.isTextBased()) ch.send({ embeds: [e] }).catch(() => {});
}

// Clean event logs (message delete, bulk delete, roles)
// No footer text at all - just the time Discord shows next to the embed.
// They go to the event log channel if one is set (/safety eventlogchannel), otherwise the normal log channel.
const EVENT_COLORS = { delete: 0xf0a232, bulk: 0xed4245, roleAdd: 0x57f287, roleRemove: 0xed4245 };

function cleanEmbed(color, authorName, authorIcon, description) {
  const e = new EmbedBuilder().setColor(color).setDescription(description || null);
  if (authorName) e.setAuthor({ name: authorName.slice(0, 256), iconURL: authorIcon || undefined });
  return e;
}

async function sendEventLog(guild, e, files) {
  const s = store.guild(guild.id);
  const id = s.eventLogChannelId || s.logChannelId;
  if (!id) return console.warn('[event logs] No log channel set. Run /safety logchannel or /safety eventlogchannel.');
  const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  if (!ch || !ch.isTextBased()) return console.warn(`[event logs] Can't find or use channel ${id}.`);
  ch.send({ embeds: [e], files: files || [] }).catch(err =>
    console.warn(`[event logs] Could not send to #${ch.name}: ${err.message} (check View Channel, Send Messages, Embed Links, Attach Files)`)
  );
}

module.exports = { embed, sendLog, sendHoneypotLog, cleanEmbed, sendEventLog, EVENT_COLORS, AttachmentBuilder };
