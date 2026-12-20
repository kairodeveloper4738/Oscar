'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder
} = require('discord.js');
const ticketSystem = require('../utils/ticketSystem');

module.exports = {
    // Only hosts button and modal handlers. It is never registered as a slash command.
    internal: true,

    data: new SlashCommandBuilder()
        .setName('ticket-close')
        .setDescription('[Internal] Close a ticket.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        return interaction.reply({ content: 'Use the **Close Ticket** button inside a ticket channel.', flags: MessageFlags.Ephemeral });
    },

    // Button click -> ask for an optional closing note before actually closing.
    // Staff-only: the ticket owner can no longer close their own ticket, the
    // same way they can't claim or delete it - only the support team decides
    // when a request is resolved.
    async handleButton(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket) {
            return interaction.reply({ content: 'This is not a ticket channel.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can close tickets.', flags: MessageFlags.Ephemeral });
        }

        if (ticket.status !== 'open') {
            return interaction.reply({ content: 'This ticket is already closed.', flags: MessageFlags.Ephemeral });
        }

        const modal = new ModalBuilder()
            .setCustomId('oscar_ticket_action_modal:ticket-close')
            .setTitle('Close Ticket')
            .addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('closing_note')
                        .setLabel('Closing note (optional)')
                        .setPlaceholder('e.g. Appeal declined, Resolved, Duplicate ticket...')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(false)
                        .setMaxLength(500)
                )
            );

        return interaction.showModal(modal);
    },

    // Modal submit -> perform the actual close. Re-checks staff status in
    // case the modal was somehow reached by a non-staff member (defense in
    // depth - the button handler above is the primary gate).
    async handleModal(interaction) {
        const ticket = ticketSystem.getTicketByChannel(interaction.channel.id);
        if (!ticket || ticket.status !== 'open') {
            return interaction.reply({ content: 'This ticket can no longer be closed.', flags: MessageFlags.Ephemeral });
        }

        if (!ticketSystem.isTicketStaff(interaction.member)) {
            return interaction.reply({ content: 'Only staff can close tickets.', flags: MessageFlags.Ephemeral });
        }

        const note = interaction.fields.getTextInputValue('closing_note')?.trim() || null;

        await interaction.deferReply();
        await ticketSystem.closeTicketFlow(interaction.channel, ticket, interaction.user, note);
        await interaction.editReply({ content: 'Ticket closed. A transcript has been sent to the DMs.' });
    }
};
