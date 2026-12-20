const { SlashCommandBuilder, PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const { requireModeration } = require("../utils/commandGuard");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("clear")
        .setDescription("Delete multiple messages.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageMessages
        )
        .addIntegerOption(option =>
            option
                .setName("amount")
                .setDescription("Number of messages to delete.")
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without ManageMessages - previously this
        // command had NO runtime authorization check at all (its
        // near-duplicate sibling /purge already had one via
        // requireModeration()).

        if (!(await requireModeration(interaction))) {
            return;
        }

        const amount = interaction.options.getInteger("amount");

        try {
            const deleted = await interaction.channel.bulkDelete(amount, true);

            await interaction.reply({
                content: `Deleted ${deleted.size} messages.`,
                flags: MessageFlags.Ephemeral
            });
        } catch (error) {
            console.error("Clear command error:", error);

            await interaction.reply({
                content:
                    "I could not delete the messages. Make sure I have the Manage Messages permission and that this channel supports message deletion.",
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
