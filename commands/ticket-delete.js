'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-delete')
        .setDescription('[Internal] Permanently delete a closed ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Delete Ticket** button inside a closed ticket.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can delete tickets.', flags: MessageFlags.Ephemeral });
        }

        // Hard gate: deletion is only allowed after the ticket has been closed,
        // even if this handler were ever reached through another path.
        if (ticket.status !== 'closed') {
            return interaction.reply({
                content: 'This ticket must be **closed** before it can be deleted.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();
        await ticketSystem.deleteTicketFlow(interaction.channel, ticket, interaction.user);
        await interaction.editReply({ content: 'Deleting this ticket...' });
    }
};
