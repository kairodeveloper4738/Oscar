'use strict';

// Sends buttons and forms with an Oscar custom ID prefix to the
// feature that owns them. Handlers are looked up by prefix, so the
// controls keep working after a restart.

const scheduledEvents = require('./scheduledEvents');
const suggestions = require('./suggestions');
const applications = require('./applications');
const embedBuilder = require('./embedBuilder');
const ticketFeedback = require('./ticketFeedback');
const tempChannelsUI = require('./tempChannelsUI');
const meUI = require('./meUI');
const setupUI = require('./setupUI');
const guideUI = require('./guideUI');
const feedbackUI = require('./feedbackUI');

const ROUTES = [
    { prefix: scheduledEvents.PREFIX, handle: scheduledEvents.handleButton, kinds: ['button'] },
    { prefix: suggestions.PREFIX, handle: suggestions.handleButton, kinds: ['button'] },
    { prefix: applications.PREFIX, handle: applications.handle, kinds: ['button', 'modal'] },
    { prefix: ticketFeedback.PREFIX, handle: ticketFeedback.handleButton, kinds: ['button'] },
    { prefix: tempChannelsUI.PREFIX, handle: tempChannelsUI.handle, kinds: ['button', 'modal', 'select'] },
    { prefix: embedBuilder.PREFIX, handle: embedBuilder.handle, kinds: ['modal'] },
    { prefix: meUI.PREFIX, handle: meUI.handle, kinds: ['button', 'modal', 'select'] },
    { prefix: setupUI.PREFIX, handle: setupUI.handle, kinds: ['button', 'select'] },
    { prefix: guideUI.PREFIX, handle: guideUI.handle, kinds: ['button', 'select'] },
    { prefix: feedbackUI.PREFIX, handle: feedbackUI.handle, kinds: ['button', 'modal', 'select'] }
];

/** Resolves true when the interaction belonged to one of these features. */
async function route(interaction) {
    const kind = interaction.isButton?.() ? 'button'
        : interaction.isModalSubmit?.() ? 'modal'
        : interaction.isAnySelectMenu?.() ? 'select'
        : null;
    if (!kind || !interaction.customId) return false;

    const entry = ROUTES.find(r => interaction.customId.startsWith(r.prefix) && r.kinds.includes(kind));
    if (!entry) return false;

    await entry.handle(interaction);
    return true;
}

module.exports = { ROUTES, route };
