'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-lock')
        .setDescription('[Internal] Lock a ticket so the owner cannot send messages.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Lock** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can lock tickets.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.locked) {
            return interaction.reply({ content: 'This ticket is already locked.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferUpdate();
        await ticketSystem.setLocked(interaction.channel, ticket, true, interaction.user);
        await interaction.followUp({ content: `Ticket locked by ${interaction.user}.` });
    }
};
