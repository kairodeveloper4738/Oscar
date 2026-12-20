const {
    SlashCommandBuilder,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const embeds = require('../utils/embeds');
const {
    parseDuration,
    formatDuration
} = require('../utils/time');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('remind')
        .setDescription('Create a personal reminder.')
        .addStringOption(option =>
            option
                .setName('time')
                .setDescription('Examples: 30s, 10m, 2h, 1d.')
                .setRequired(true)
                .setMaxLength(20)
        )
        .addStringOption(option =>
            option
                .setName('message')
                .setDescription('What should Oscar remind you about?')
                .setRequired(true)
                .setMaxLength(1000)
        ),

    async execute(interaction) {

        // Parse duration

        const input =
            interaction.options
                .getString('time')
                .trim()
                .toLowerCase();

        const ms = parseDuration(input);

        // Validate duration

        const MINIMUM = 5 * 1000;
        const MAXIMUM = 30 * 24 * 60 * 60 * 1000;

        if (
            !ms ||
            ms < MINIMUM ||
            ms > MAXIMUM
        ) {
            return interaction.reply({
                content:
                    'Use a valid duration between 5 seconds and 30 days.\n\n' +
                    'Examples: `30s`, `10m`, `2h`, `1d`',
                flags: MessageFlags.Ephemeral
            });
        }

        // Message

        const text =
            interaction.options
                .getString('message')
                .trim();

        if (!text.length) {
            return interaction.reply({
                content:
                    'Your reminder message cannot be empty.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Create reminder

        try {
            const reminderId =
                db.addReminder(
                    interaction.user.id,
                    interaction.channel.id,
                    interaction.guild?.id || null,
                    text,
                    Date.now() + ms
                );

            // Confirmation

            const embed = new EmbedBuilder()
                .setColor(embeds.COLORS.primary)
                .setTitle('Reminder Set')
                .setDescription(
                    `I'll remind you in **${formatDuration(ms)}**.`
                )
                .addFields(
                    {
                        name: 'Reminder',
                        value: text.slice(0, 1024)
                    },
                    {
                        name: 'Reminder ID',
                        value: `\`#${reminderId}\``,
                        inline: true
                    },
                    {
                        name: 'In',
                        value: `\`${formatDuration(ms)}\``,
                        inline: true
                    }
                );

            return interaction.reply({
                embeds: [embed]
            });

        } catch (error) {
            console.error(
                'Reminder creation error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to create your reminder. Please try again later.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};