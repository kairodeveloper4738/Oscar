'use strict';

// TICKET FEEDBACK
//
// When a ticket closes, its owner gets a message with five rating buttons.
// The rating is saved on the ticket and posted to the ticket log.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } = require('discord.js');

const ticketSystem = require('../utils/ticketSystem');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

const PREFIX = 'oscar_fb:';

const LABELS = { 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Very good', 5: 'Excellent' };

function buildRequest(ticket, guildName) {
    return {
        embeds: [new EmbedBuilder()
            .setColor(embeds.COLORS.info)
            .setTitle('How was your support?')
            .setDescription(`Your ticket \`${ticket.ticketId}\` in ${guildName} was closed. Rate the help you got.`)],
        components: [new ActionRowBuilder().addComponents(
            ...[1, 2, 3, 4, 5].map(n =>
                new ButtonBuilder().setCustomId(`${PREFIX}${ticket.ticketId}:${n}`).setLabel(`${n} - ${LABELS[n]}`).setStyle(ButtonStyle.Secondary)
            )
        )]
    };
}

/** DM the ticket owner. Resolves false when they have DMs closed. */
async function request(client, ticket, guildName) {
    if (ticket.feedback?.rating) return false;

    try {
        const user = await client.users.fetch(ticket.userId);
        await user.send(buildRequest(ticket, guildName));
        return true;
    } catch {
        return false;
    }
}

async function handleButton(interaction) {
    const [, ticketId, rawRating] = interaction.customId.split(':');
    const rating = Number(rawRating);
    const ticket = ticketSystem.getAllTickets().find(t => t.ticketId === ticketId);

    if (!ticket || !(rating >= 1 && rating <= 5)) {
        return interaction.reply({ content: 'This rating is no longer available.', flags: MessageFlags.Ephemeral });
    }

    // Only the person who opened the ticket can rate it.
    if (interaction.user.id !== ticket.userId) {
        return interaction.reply({ content: 'Only the person who opened the ticket can rate it.', flags: MessageFlags.Ephemeral });
    }

    if (ticket.feedback?.rating) {
        return interaction.reply({ content: 'You already rated this ticket.', flags: MessageFlags.Ephemeral });
    }

    const updated = ticketSystem.updateTicket(ticket.ticketId, { feedback: { rating, at: new Date().toISOString() } });

    await interaction.update({
        embeds: [new EmbedBuilder().setColor(embeds.COLORS.success).setDescription(`Thanks. You rated ticket \`${ticket.ticketId}\` ${rating} out of 5.`)],
        components: []
    });

    try {
        const guild = interaction.client.guilds.cache.get(ticket.guildId);
        if (guild) await ticketSystem.logAction(guild, updated ?? ticket, 'feedback', interaction.user, `Rating: ${rating}/5 (${LABELS[rating]})`);
    } catch (error) {
        log.warn('Could not log ticket feedback', { error: error.message });
    }
}

module.exports = { PREFIX, LABELS, buildRequest, request, handleButton };
