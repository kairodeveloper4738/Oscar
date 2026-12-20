'use strict';

const welcome = require('../services/welcome');
const inviteTracker = require('../services/inviteTracker');
const autorole = require('../services/autorole');
const invites = require('../services/invites');
const feedbackUI = require('../services/feedbackUI');
const log = require('../utils/logger');

// Each step is independent: one failing never stops the others.
async function step(label, fn) {
    try {
        return await fn();
    } catch (error) {
        log.error(`${label} failed`, error);
        return null;
    }
}

module.exports = {
    name: 'guildMemberAdd',

    async execute(member) {
        // Bots are welcomed too, with who added them. They get the
        // bot autoroles, not the member ones.
        if (member.user.bot) {
            const addedBy = await step('Bot adder lookup', () => inviteTracker.findBotAdder(member));

            await step('Welcome', () => welcome.handleJoin(member, { addedBy }));
            await step('Autorole', () => autorole.apply(member));
            return;
        }

        // 1. Work out who invited them (never throws; null if unknown).
        const invite = await step('Invite tracking', () => inviteTracker.trackJoin(member));

        // 2. Remember how they joined and send the welcome.
        await step('Welcome', () => welcome.handleJoin(member, { invite }));

        // 3. Autoroles.
        await step('Autorole', () => autorole.apply(member));

        // 4. A short thank-you DM that offers feedback, when the server turned it on.
        await step('Feedback welcome DM', () => feedbackUI.sendWelcomeDm(member));

        // 5. Invite rewards for whoever invited them.
        if (invite?.inviterId) {
            await step('Invite rewards', () => invites.applyRewards(member.guild, invite.inviterId));
        }
    }
};
