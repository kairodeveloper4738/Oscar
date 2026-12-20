'use strict';

const inviteTracker = require('../services/inviteTracker');

module.exports = {
    name: 'inviteDelete',

    execute(invite) {
        inviteTracker.onInviteDelete(invite);
    }
};
