'use strict';

const welcome = require('../services/welcome');
const afk = require('../services/afk');
const invites = require('../services/invites');
const log = require('../utils/logger');

module.exports = {
    name: 'guildMemberRemove',

    async execute(member) {
        // 1. Clean up any AFK record/watcher subscriptions for the
        // departing member. Synchronous and self-contained (own
        // try/catch), so it can never block or break the goodbye
        // message below.
        afk.handleMemberLeave(member);

        try {
            invites.markLeft(member.guild.id, member.id);
        } catch (error) {
            log.warn('Could not record an invite leave', { error: error.message });
        }

        // 2. Bots don't get a goodbye.
        if (member.user?.bot) {
            return;
        }

        // 3. Work out how they left (on their own, kicked or banned),
        // write it down and post the goodbye card.
        await welcome.handleLeave(member);
    }
};
