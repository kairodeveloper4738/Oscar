const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const welcome = require('../services/welcome');

// Each feature is tested on its own: /test welcome only uses the
// welcome channel, /test goodbye only the goodbye channel.

module.exports = {
    data: new SlashCommandBuilder()
        .setName('test')
        .setDescription('Send a test message without waiting for a real join or leave.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub =>
            sub
                .setName('welcome')
                .setDescription('Send a test welcome message with you as the new member.')
        )
        .addSubcommand(sub =>
            sub
                .setName('goodbye')
                .setDescription('Send a test goodbye message with you as the member who left.')
                .addStringOption(option => option
                    .setName('type')
                    .setDescription('How you leave in the test (default: on your own).')
                    .addChoices(
                        { name: 'Left on their own', value: 'left' },
                        { name: 'Kicked', value: 'kick' },
                        { name: 'Banned', value: 'ban' }
                    ))
        ),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/test welcome',
        examples: ['/test welcome', '/test goodbye', '/test goodbye type:Kicked'],
        relatedCommands: ['welcome', 'goodbye']
    },

    async execute(interaction) {
        if (!interaction.guild) {
            return interaction.reply({
                content: 'This command can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (!interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const sub = interaction.options.getSubcommand();

        const sent = sub === 'welcome'
            ? await welcome.sendJoinMessage(interaction.member)
            : await welcome.sendLeaveMessage(
                interaction.member,
                welcome.previewLeaveInfo(
                    interaction.member,
                    interaction.options.getString?.('type') || 'left',
                    interaction.member.id
                )
            );

        await interaction.reply({
            content: sent
                ? `Sent a test ${sub} message to the ${sub} channel.`
                : `Could not send the test message. Run \`/${sub} status\` to check that the channel is set, ` +
                  'the message is on, and I can send embeds there.',
            flags: MessageFlags.Ephemeral
        });
    }
};
