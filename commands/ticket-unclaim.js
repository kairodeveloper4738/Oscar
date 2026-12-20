'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-unclaim')
        .setDescription('[Internal] Unclaim a ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Unclaim** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can unclaim tickets.', flags: MessageFlags.Ephemeral });
        }

        if (!ticket.claimedById) {
            return interaction.reply({ content: 'This ticket is not currently claimed.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferUpdate();
        await ticketSystem.unclaimTicket(interaction.channel, ticket, interaction.user);
        await interaction.followUp({ content: `Unclaimed by ${interaction.user}.` });
    }
};
