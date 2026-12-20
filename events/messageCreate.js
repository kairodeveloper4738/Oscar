'use strict';

const messageActivity = require('../services/messageActivity');
const automod = require('../services/automod');
const leveling = require('../services/leveling');
const afk = require('../services/afk');
const snipe = require('../services/snipe');
const prefixCommands = require('../services/prefixCommands');
const sticky = require('../services/sticky');
const autoResponder = require('../services/autoResponder');
const log = require('../utils/logger');
const honeypot = require('../safety/src/modules/honeypot');


// Event

module.exports = {

    name: 'messageCreate',

    async execute(message) {

        // Ignore bots

        if (message.author?.bot) {
            return;
        }


        // Ignore dms

        if (!message.guild) {
            return;
        }


        // Ignore webhooks / system messages

        if (message.webhookId || message.system) {
            return;
        }

        // Honeypot messages are handled by the safety event listener. Skip
        // normal community processing here so a member cannot farm XP or
        // activity from messages that the honeypot immediately removes.
        if (honeypot.isHoneypotChannel(message.guild.id, message.channel.id)) {
            return;
        }


        // MESSAGE ACTIVITY TRACKING
        //
        // Runs for every guild message. Aggregated counters only;
        // never message content. Failures here must never crash the
        // event handler (see utils/logger usage below).

        try {

            messageActivity.trackMessage(
                message.guild.id,
                message.author.id,
                message.createdTimestamp
            );

        } catch (error) {

            log.error(
                'Message activity tracking failed',
                error
            );
        }


        // SNIPE CAPTURE
        //
        // Keeps a short-lived copy of the message so /snipe can still
        // show it if it is deleted after Discord's cache has dropped
        // it (retention is bounded - see services/snipe.js). Runs
        // before automod on purpose so automod removals are
        // recoverable too. Never throws.

        try {

            snipe.captureMessage(message);

        } catch (error) {

            log.error(
                'Snipe capture failed',
                error
            );
        }


        // AFK
        //
        // Runs for every guild message. Auto-clears the sender's own AFK status (if any) and
        // sends a notice for any AFK users they mentioned. See
        // services/afk.js. Deliberately runs before automod: if
        // automod is about to delete this message for an unrelated
        // reason, the sender still genuinely sent a message and
        // should still come off AFK. A failure here must never
        // break automod, same principle as message activity
        // tracking above.

        try {

            await afk.handleMessage(message);

        } catch (error) {

            log.error(
                'AFK handling failed',
                error
            );
        }


        // AUTOMOD
        //
        // A failure here must never break the event handler, same
        // principle as message activity tracking above.

        try {

            const automodResult =
                await automod.handle(message);

            if (automodResult) {
                return;
            }

        } catch (error) {

            log.error(
                'AutoMod handling failed',
                error
            );
        }

        try {
            await leveling.handleMessage(message);
        } catch (error) {
            log.error(
                'Level tracking failed',
                error
            );
        }

        // Text commands such as .snipe (never throws).
        if (await prefixCommands.handle(message)) {
            return;
        }

        // Count member messages, so an auto message can wait for the channel to be active.
        try {
            require('../services/autoMessages').noteMessage(message);
        } catch (error) {
            log.error('Auto message counting failed', error);
        }

        // Automatic replies to saved triggers.
        try {
            await autoResponder.handleMessage(message);
        } catch (error) {
            log.error(
                'Auto response failed',
                error
            );
        }

        // Keep a sticky message at the bottom of its channel.
        try {
            await sticky.handleMessage(message);
        } catch (error) {
            log.error(
                'Sticky message failed',
                error
            );
        }
    }
};
