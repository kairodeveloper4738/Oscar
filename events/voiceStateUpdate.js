'use strict';

const voiceHub = require('../services/voiceHub');
const log = require('../utils/logger');

module.exports = {
    name: 'voiceStateUpdate',

    async execute(oldState, newState) {
        try {
            await voiceHub.handleVoiceStateUpdate(oldState, newState);
        } catch (error) {
            log.error('voiceStateUpdate handler failed', error);
        }
    }
};
