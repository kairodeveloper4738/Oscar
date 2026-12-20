'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-reopen')
        .setDescription('[Internal] Reopen a closed ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Reopen** button inside a closed ticket.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can reopen tickets.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.status !== 'closed') {
            return interaction.reply({ content: 'This ticket is not closed.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply();
        await ticketSystem.reopenTicketFlow(interaction.channel, ticket, interaction.user);
        await interaction.editReply({ content: 'Ticket reopened.' });
    }
};
