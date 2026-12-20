'use strict';

const db = require('./database');
const { EmbedBuilder } = require('discord.js');
const log = require('../utils/logger');
const embeds = require('../utils/embeds');

// Reminder delivery loop.
//
// Reminders are only marked as sent AFTER a successful Discord
// delivery - never before. Marking-then-sending meant a deleted
// channel, a missing permission, or a transient Discord API error
// would silently swallow the reminder forever with no delivery and
// no record of the failure.
//
// A reminder that keeps failing (deleted channel, missing perms)
// would otherwise be retried every tick forever. failureCounts is an
// in-memory, per-process counter - not persisted, so it resets on
// restart - used only to give up on a reminder after a few
// consecutive failures instead of hammering the Discord API/logs
// indefinitely. No schema migration was needed for this.

const INTERVAL_MS = 5000;
const MAX_ATTEMPTS = 5;

let timer = null;
let client = null;
let ticking = false;

const failureCounts = new Map();

async function deliver(reminder) {
    const channel = client.channels.cache.get(reminder.channel_id);

    if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased()) {
        // Deleted channel / bot no longer has access / not text-based:
        // this will never succeed on retry. Log it and give up rather
        // than silently discarding it or retrying forever.
        log.warn(`Reminder #${reminder.id} could not be delivered: channel ${reminder.channel_id} is missing or not usable.`);
        db.markReminderSent(reminder.id);
        failureCounts.delete(reminder.id);
        return;
    }

    const embed = new EmbedBuilder()
        .setColor(embeds.COLORS.primary)
        .setTitle('Reminder')
        .setDescription(reminder.content);

    try {
        await channel.send({
            content: `<@${reminder.user_id}>`,
            embeds: [embed]
        });

        // Only mark as sent once Discord has actually accepted the message.
        db.markReminderSent(reminder.id);
        failureCounts.delete(reminder.id);

    } catch (error) {
        const attempts = (failureCounts.get(reminder.id) || 0) + 1;

        if (attempts >= MAX_ATTEMPTS) {
            log.error(
                `Reminder #${reminder.id} failed ${attempts} time(s); giving up and marking as sent to stop retrying.`,
                error
            );
            db.markReminderSent(reminder.id);
            failureCounts.delete(reminder.id);
        } else {
            failureCounts.set(reminder.id, attempts);
            log.warn(
                `Reminder #${reminder.id} delivery failed (attempt ${attempts}/${MAX_ATTEMPTS}); will retry.`,
                error
            );
        }
    }
}

async function tick() {
    // Guard against overlapping ticks: if a previous tick is still
    // working through a large batch when the next interval fires,
    // skip rather than run two ticks concurrently against the same
    // due-reminder set.
    if (ticking) {
        return;
    }

    ticking = true;

    try {
        const due = db.dueReminders();

        for (const reminder of due) {
            await deliver(reminder);
        }
    } catch (error) {
        log.error('Reminder tick failed', error);
    } finally {
        ticking = false;
    }
}

function start(discordClient) {
    if (timer) {
        // start() must not create duplicate workers if called more than once.
        return;
    }

    client = discordClient;

    timer = setInterval(() => {
        tick().catch(error => log.error('Unhandled reminder tick error', error));
    }, INTERVAL_MS);

    timer.unref();
}

function stop() {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }

    // Calling stop() multiple times is safe: clearInterval on an
    // already-cleared timer is a no-op, and the guard above prevents
    // calling it on `null`.
}

module.exports = { start, stop };
