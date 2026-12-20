'use strict';

// Whether each feature is switched on in a server, and whether Oscar has the
// permissions it needs for it. This never throws: when a state cannot be read,
// the answer is "unknown" and the checkup says which command to look at.

const { PermissionsBitField } = require('discord.js');
const featureSettings = require('./featureSettings');
const { FEATURES } = require('./features');

function safely(read) {
    try { return read(); } catch { return 'unknown'; }
}

const reader = {
    safety: guild => {
        const store = require('../safety/src/utils/store').guild(guild.id);
        return (store.honeypotChannelIds?.length || store.antiRaid || store.protection) ? 'on' : 'off';
    },
    tickets: guild => (require('./ticketConfig').getSettings(guild.id).panel_message_id ? 'on' : 'off'),
    welcome: guild => (require('./database').guild(guild.id).welcome_enabled ? 'on' : 'off'),
    levels: guild => (require('./database').guild(guild.id).xp_enabled ? 'on' : 'off'),
    starboard: guild => (require('./database').guild(guild.id).starboard_channel_id ? 'on' : 'off'),
    tempchannels: guild => (require('./tempChannels').isConfigured(guild.id) ? 'on' : 'off'),
    suggestions: guild => (require('./suggestions').getChannelId(guild.id) ? 'on' : 'off'),
    birthdays: guild => (require('./birthdays').getConfig(guild.id)?.channel_id ? 'on' : 'off'),
    'member-space': guild => (
        featureSettings.isEnabled(guild.id, 'quiet_hours', true) || featureSettings.isEnabled(guild.id, 'time_capsules', true) ? 'on' : 'off'
    ),
    roles: () => 'on'
};

/** 'on', 'off', 'always' (nothing to set up) or 'unknown'. */
function stateOf(guild, feature) {
    if (reader[feature.id]) return safely(() => reader[feature.id](guild));
    return feature.kind === 'always' ? 'always' : 'unknown';
}

/** The permissions this feature needs that Oscar does not have in this server. */
function missingPermissions(guild, feature) {
    const me = guild.members?.me;
    if (!me || !feature.permissions?.length) return [];
    return feature.permissions.filter(name => !me.permissions.has(PermissionsBitField.Flags[name]));
}

function checkup(guild) {
    return FEATURES.map(feature => {
        const state = stateOf(guild, feature);
        const missing = state === 'off' || state === 'unknown' ? [] : missingPermissions(guild, feature);
        return { feature, state, missing };
    });
}

module.exports = { stateOf, missingPermissions, checkup };
