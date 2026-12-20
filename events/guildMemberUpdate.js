'use strict';

const afk = require('../services/afk');
const log = require('../utils/logger');

module.exports = {
    name: 'guildMemberUpdate',

    async execute(oldMember, newMember) {

        // AFK nickname synchronization
        //
        // Only does anything when the member is currently AFK (see
        // services/afk.js handleNicknameSync() - it also ignores
        // this service's own nickname writes reflecting back, so
        // this can never loop).

        try {
            if (oldMember.nickname !== newMember.nickname) {
                await afk.handleNicknameSync(oldMember, newMember);
            }

        } catch (error) {
            log.error(
                `guildMemberUpdate AFK handling failed for ${newMember?.id}`,
                error
            );
        }
    }
};
