const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('purge')
        .setDescription('Bulk delete recent messages.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageMessages
        )
        .addIntegerOption(option =>
            option
                .setName('amount')
                .setDescription('Number of messages to delete (1-100)')
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(true)
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Only delete this user\'s messages')
                .setRequired(false)
        ),

    async execute(interaction) {
        // Oscar moderation permission check
        if (!(await requireModeration(interaction))) {
            return;
        }

        const amount = interaction.options.getInteger('amount');
        const user = interaction.options.getUser('user');

        await interaction.deferReply({
            flags: MessageFlags.Ephemeral
        });

        try {
            const messages = await interaction.channel.messages.fetch({
                limit: 100
            });

            const matchingMessages = [...messages.values()]
                .filter(message => !user || message.author.id === user.id)
                .slice(0, amount);

            if (!matchingMessages.length) {
                return interaction.editReply(
                    'No matching recent messages were found.'
                );
            }

            const deleted = await interaction.channel.bulkDelete(
                matchingMessages,
                true
            );

            if (!deleted.size) {
                return interaction.editReply(
                    'No messages could be deleted. Messages older than 14 days cannot be bulk deleted.'
                );
            }

            const targetText = user
                ? ` from <@${user.id}>`
                : '';

            await interaction.editReply(
                `Deleted ${deleted.size} message${deleted.size === 1 ? '' : 's'}${targetText}.`
            );

        } catch (error) {
            console.error('Purge command error:', error);

            await interaction.editReply(
                'I could not delete the messages. Make sure I have the Manage Messages permission and that this channel supports message deletion.'
            );
        }
    }
};