'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

// Handles the "Review History" button present on every ticket, open or
// closed. Read-only, so unlike claim/close/delete/priority it's available
// to the ticket owner as well as staff - reviewing your own timeline
// doesn't change ticket state.
module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-history')
        .setDescription('[Internal] Review a ticket\'s audit history.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Review History** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        const isStaff = ticketSystem.isTicketStaff(interaction.member);
        const isOwner = ticket.userId === interaction.user.id;
        if (!isStaff && !isOwner) {
            return interaction.reply({ content: 'You cannot view this ticket\'s history.', flags: MessageFlags.Ephemeral });
        }

        return interaction.reply({
            embeds: [ticketSystem.makeTicketHistoryEmbed(ticket)],
            flags: MessageFlags.Ephemeral
        });
    }
};
