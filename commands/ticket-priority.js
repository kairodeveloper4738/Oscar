'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

// Handles the priority select menu (oscar_ticket_priority) shown on every
// open ticket. Not a real slash command - same pattern as ticket-claim.js,
// ticket-lock.js, etc.: registered only so the interactionCreate router can
// look it up by name.
module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-priority')
        .setDescription('[Internal] Set a ticket\'s priority.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the priority menu inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleSelect(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can change ticket priority.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.status !== 'open') {
            return interaction.reply({ content: 'This ticket is not open.', flags: MessageFlags.Ephemeral });
        }

        const priorityKey = interaction.values[0];
        await interaction.deferUpdate();
        const updated = await ticketSystem.setPriority(interaction.channel, ticket, priorityKey, interaction.user);
        await interaction.followUp({
            content: `Priority set to **${ticketSystem.getPriorityConfig(updated.priority).label}** by ${interaction.user}.`,
            flags: MessageFlags.Ephemeral
        });
    }
};
