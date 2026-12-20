'use strict';

const snipeLive = require('../services/snipeLive');
const log = require('../utils/logger');

module.exports = {
    name: 'messageReactionRemove',

    async execute(reaction, user) {
        try {
            snipeLive.recordReactionRemove(reaction, user);
        } catch (error) {
            log.error('Reaction snipe capture failed', error);
        }
    }
};
