'use strict';

const snipe = require('../services/snipe');
const log = require('../utils/logger');

module.exports = {

    name: 'messageDelete',

    async execute(message) {

        // Snipe: synchronous (one small DB write; the slow audit-log
        // lookup is scheduled in the background by the service).
        // The database layer ignores duplicate delete events.
        try {

            snipe.recordDeletion(message);

        } catch (error) {

            log.error(
                'Snipe deletion tracking failed',
                error
            );
        }
    }
};
