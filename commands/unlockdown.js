const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unlockdown')
        .setDescription('Unlock all text channels.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageChannels
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        // Defer

        await interaction.deferReply({
            flags: MessageFlags.Ephemeral
        });

        let unlocked = 0;
        let failed = 0;

        // Unlock channels

        for (const channel of interaction.guild.channels.cache.values()) {

            if (
                channel.type !== ChannelType.GuildText &&
                channel.type !== ChannelType.GuildAnnouncement
            ) {
                continue;
            }

            try {
                await channel.permissionOverwrites.edit(
                    interaction.guild.roles.everyone,
                    {
                        SendMessages: null
                    }
                );

                unlocked++;

            } catch (error) {
                failed++;

                console.error(
                    `Could not unlock #${channel.name}:`,
                    error
                );
            }
        }

        // Result

        let result =
            `Server lockdown removed.\n` +
            `Unlocked ${unlocked} channel${unlocked === 1 ? '' : 's'}.`;

        if (failed > 0) {
            result +=
                `\nFailed to unlock ${failed} channel${failed === 1 ? '' : 's'}.`;
        }

        return interaction.editReply(result);
    }
};