const db = require('../services/database');

// Starboard reaction removal.
//
// messageReactionAdd (events/messageReactionAdd.js) posts/updates the
// starboard entry as stars come in, but nothing previously listened
// for stars being removed, so a message that dropped below the
// configured threshold (or lost stars generally) stayed on the
// starboard forever with a stale count. This mirrors the add handler
// as closely as possible so the two stay easy to compare.

module.exports = {
    name: 'messageReactionRemove',

    async execute(reaction, user) {

        if (user.bot) {
            return;
        }

        try {

            if (reaction.partial) {
                await reaction.fetch().catch(() => {});
            }

            if (reaction.emoji.name !== '⭐') {
                return;
            }

            let message = reaction.message;

            if (message.partial) {
                message = await message.fetch().catch(() => null);
            }

            if (!message) {
                // Original message was deleted; nothing left to sync.
                return;
            }

            const guild = message.guild;

            if (!guild) {
                return;
            }

            const cfg = db.guild(guild.id);

            if (!cfg.starboard_channel_id) {
                return;
            }

            const existing = db.db
                .prepare('SELECT * FROM starboard_messages WHERE guild_id=? AND message_id=?')
                .get(guild.id, message.id);

            if (!existing) {
                // Never made the starboard (or was already removed) - nothing to do.
                return;
            }

            const count = reaction.count || 0;
            const threshold = Number(cfg.starboard_threshold || 3);

            const starboardChannel =
                guild.channels.cache.get(existing.channel_id) ||
                guild.channels.cache.get(cfg.starboard_channel_id);

            if (count < threshold) {

                // Fell below the threshold: remove the starboard entry
                // entirely, matching the existing "only shown once it
                // qualifies" behavior on the way in.
                if (starboardChannel?.isTextBased()) {

                    const starMessage = existing.star_message_id
                        ? await starboardChannel.messages.fetch(existing.star_message_id).catch(() => null)
                        : null;

                    if (starMessage) {
                        await starMessage.delete().catch(() => {});
                    }
                }

                db.db
                    .prepare('DELETE FROM starboard_messages WHERE guild_id=? AND message_id=?')
                    .run(guild.id, message.id);

                return;
            }

            // Still above threshold: just refresh the displayed count.
            if (!starboardChannel?.isTextBased() || !existing.star_message_id) {
                return;
            }

            const starMessage = await starboardChannel.messages
                .fetch(existing.star_message_id)
                .catch(() => null);

            if (!starMessage) {
                // Starboard message itself was deleted independently,
                // drop the stale row so a future star can recreate it.
                db.db
                    .prepare('DELETE FROM starboard_messages WHERE guild_id=? AND message_id=?')
                    .run(guild.id, message.id);
                return;
            }

            await starMessage.edit({ content: `⭐ **${count}**` }).catch(() => {});

            db.db
                .prepare('UPDATE starboard_messages SET stars=? WHERE guild_id=? AND message_id=?')
                .run(count, guild.id, message.id);

        } catch (error) {
            // Reaction/member data can legitimately be unavailable
            // (uncached, deleted, etc.) - never let that crash the
            // event loader.
            console.error('messageReactionRemove (starboard) error:', error);
        }
    }
};
