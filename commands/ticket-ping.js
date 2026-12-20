'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

// This file is not meant to be used as a real slash command - it exists so
// the interactionCreate router can look it up by name and call handleButton.
// setDefaultMemberPermissions(Administrator) keeps it out of the average
// member's command picker.
module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-ping')
        .setDescription('[Internal] Ping staff about a waiting ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Ping Staff** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.status !== 'open') {
            return interaction.reply({ content: 'This ticket is not open.', flags: MessageFlags.Ephemeral });
        }

        const isOwner = interaction.user.id === ticket.userId;
        const isStaff = ticketSystem.isTicketStaff(interaction.member);
        if (!isOwner && !isStaff) {
            return interaction.reply({ content: 'Only the ticket owner or staff can ping staff on this ticket.', flags: MessageFlags.Ephemeral });
        }

        const result = await ticketSystem.pingStaffForTicket(interaction.channel, ticket, interaction.user);

        if (!result.ok) {
            const retryTimestamp = Math.floor((Date.now() + result.retryAfterMs) / 1000);
            return interaction.reply({
                content: `Staff was already pinged recently for this ticket. You can ping again <t:${retryTimestamp}:R>.`,
                flags: MessageFlags.Ephemeral
            });
        }

        return interaction.reply({ content: 'Staff has been pinged. Thanks for your patience!', flags: MessageFlags.Ephemeral });
    }
};
