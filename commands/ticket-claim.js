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
        .setName('ticket-claim')
        .setDescription('[Internal] Claim a ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Claim** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can claim tickets.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.status !== 'open') {
            return interaction.reply({ content: 'This ticket is not open.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferUpdate();

        if (ticket.claimedById === interaction.user.id) {
            await ticketSystem.unclaimTicket(interaction.channel, ticket, interaction.user);
            await interaction.followUp({ content: `Unclaimed by ${interaction.user}.` });
            return;
        }

        // ticketSystem.claimTicket() performs an atomic check-and-set
        // (re-reads the ticket and only claims it if still
        // unclaimed) rather than trusting the `ticket` object read
        // at the top of this function, which can be stale by the
        // time we get here - deferUpdate() above is a real
        // event-loop yield point another click can run inside of.
        const result = await ticketSystem.claimTicket(interaction.channel, ticket, interaction.user);

        if (!result.ok) {
            const claimedBy = result.ticket?.claimedById;

            return interaction.followUp({
                content: claimedBy
                    ? `This ticket is already claimed by <@${claimedBy}>.`
                    : 'This ticket could not be claimed.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.followUp({
            content: `${ticket.userMention}, thanks for contacting **${interaction.guild?.name || ticket.guildName || 'the server'} Support**! Your ticket has been claimed by ${interaction.user} - they'll be with you shortly.`
        });
    }
};
