'use strict';

const snipe = require('../services/snipe');
const log = require('../utils/logger');

// BULK DELETE
//
// /clear, /purge and Discord's own bulk delete emit
// messageDeleteBulk INSTEAD of one messageDelete per message, so
// without this handler those messages would never reach /snipe.
//
// Discord's audit log does not say which message belonged to a bulk
// entry, so the deleter is left unknown (see services/snipe.js).

module.exports = {

    name: 'messageDeleteBulk',

    async execute(messages) {

        try {

            snipe.recordBulkDeletion(messages);

        } catch (error) {

            log.error(
                'Snipe bulk deletion tracking failed',
                error
            );
        }
    }
};
