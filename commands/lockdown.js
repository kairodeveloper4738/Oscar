const {
    SlashCommandBuilder,
    ChannelType,
    PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const { requireModeration } = require("../utils/commandGuard");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("lockdown")
        .setDescription("Lock all text channels.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageChannels
        ),

    async execute(interaction) {

        // OSCAR moderation check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without ManageChannels - previously this
        // server-wide command had NO runtime authorization check at
        // all (its sibling /unlockdown already had one). No member/
        // role hierarchy check is applicable here since the action
        // targets each channel's @everyone overwrite, not a
        // specific member/role.

        if (!(await requireModeration(interaction))) {
            return;
        }

        await interaction.deferReply();

        let locked = 0;
        let failed = 0;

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
                        SendMessages: false
                    }
                );

                locked++;
            } catch (error) {
                failed++;

                console.error(
                    `[Oscar] Could not lock ${channel.name}:`,
                    error
                );
            }
        }

        await interaction.editReply({
            content:
                `Server lockdown activated.\n\n` +
                `Locked: ${locked} channels\n` +
                `Failed: ${failed} channels`
        });
    }
};