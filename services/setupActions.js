'use strict';

// What the setup wizard and the guide can switch on without asking anything else.
// A feature that is not listed here has its own setup command, and the wizard
// says which one to run.

const featureSettings = require('./featureSettings');

const ACTIONS = {
    // Creates the category, the channel that holds the button, and posts the panel.
    tempchannels: async guild => {
        const temp = require('./tempChannels');
        if (temp.isConfigured(guild.id)) return { ok: true, text: 'Temporary channels were already set up.' };

        const done = await require('./tempChannelsUI').quickSetup(guild);
        return done.ok
            ? { ok: true, text: `Temporary channels are ready. Members create theirs from ${done.channel}.` }
            : { ok: false, text: done.text };
    },

    // These work from the first message. Switching them on only clears an earlier "off".
    'member-space': async guild => {
        featureSettings.setEnabled(guild.id, 'quiet_hours', true);
        featureSettings.setEnabled(guild.id, 'time_capsules', true);
        return { ok: true, text: 'Quiet hours and time capsules are on. Members find them in `/me`.' };
    },

    roles: async () => ({ ok: true, text: 'Temporary roles are ready. Use `/temprole give`.' })
};

const canAutoSetUp = featureId => !!ACTIONS[featureId];

async function run(featureId, guild) {
    const action = ACTIONS[featureId];
    if (!action) return { ok: false, text: 'This one has its own setup command.' };

    try {
        return await action(guild);
    } catch (error) {
        return { ok: false, text: 'I could not finish that. Check that I have Manage Channels and Manage Roles, then try again.' };
    }
}

module.exports = { canAutoSetUp, run };
