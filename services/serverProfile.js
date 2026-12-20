'use strict';

// What kind of server this is and how big it is. Size comes from the member count
// unless staff choose one. Type is what staff pick in the setup wizard.

const featureSettings = require('./featureSettings');
const { SIZES, TYPES, sizeFor } = require('./features');

const FEATURE = 'server_profile';

function get(guild) {
    const memberCount = guild.memberCount ?? 0;
    const auto = sizeFor(memberCount);
    const overrideId = featureSettings.get(guild.id, FEATURE, 'size', null);
    const size = SIZES.find(s => s.id === overrideId) ?? auto;
    const typeId = featureSettings.get(guild.id, FEATURE, 'type', null);

    return {
        memberCount,
        auto,
        size,
        overridden: size.id !== auto.id,
        type: TYPES.find(t => t.id === typeId) ?? null,
        setupDone: featureSettings.get(guild.id, FEATURE, 'setup_done', false) === true
    };
}

const setType = (guildId, typeId) => featureSettings.set(guildId, FEATURE, 'type', TYPES.some(t => t.id === typeId) ? typeId : null);
const setSize = (guildId, sizeId) => featureSettings.set(guildId, FEATURE, 'size', SIZES.some(s => s.id === sizeId) ? sizeId : null);
const markSetupDone = guildId => featureSettings.set(guildId, FEATURE, 'setup_done', true);

module.exports = { FEATURE, get, setType, setSize, markSetupDone };
