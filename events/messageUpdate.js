'use strict';

const snipeLive = require('../services/snipeLive');
const log = require('../utils/logger');

module.exports = {
    name: 'messageUpdate',

    async execute(oldMessage, newMessage) {
        try {
            snipeLive.recordEdit(oldMessage, newMessage);
        } catch (error) {
            log.error('Edit snipe capture failed', error);
        }
    }
};
