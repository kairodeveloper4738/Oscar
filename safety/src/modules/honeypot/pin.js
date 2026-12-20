const { PermissionFlagsBits, MessageType } = require('discord.js');

// Keeps the honeypot panel pinned in its channel so it is always the first
// thing a member sees there. Discord posts a "pinned a message" line
// every time something is pinned; that line is removed again so the
// channel stays clean.

async function removePinNotice(message) {
  const recent = await message.channel.messages.fetch({ limit: 5, after: message.id });
  const notice = recent.find((m) => m.type === MessageType.ChannelPinnedMessage && m.reference?.messageId === message.id);

  if (notice?.deletable) await notice.delete();
}

async function pinPanel(message) {
  if (!message || typeof message.pin !== 'function') return { ok: false, reason: 'There is no panel message to pin.' };
  if (message.pinned) return { ok: true, already: true };

  const me = message.guild?.members?.me;
  const perms = me && message.channel.permissionsFor?.(me);

  if (perms && !perms.has(PermissionFlagsBits.PinMessages) && !perms.has(PermissionFlagsBits.ManageMessages)) {
    return { ok: false, reason: 'I need the Pin Messages permission in that channel.' };
  }

  try {
    await message.pin('Honeypot safety panel');
  } catch (error) {
    if (error?.code === 30003) return { ok: false, reason: 'That channel already has 50 pinned messages. Unpin one and run this again.' };
    if (error?.code === 50013) return { ok: false, reason: 'I need the Pin Messages permission in that channel.' };
    return { ok: false, reason: error?.message || 'Discord would not let me pin it.' };
  }

  await removePinNotice(message).catch(() => {});
  return { ok: true };
}

module.exports = { pinPanel };
