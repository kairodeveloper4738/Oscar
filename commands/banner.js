const {
    SlashCommandBuilder,
    MessageFlags
} = require("discord.js");

const embeds = require("../utils/embeds");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("banner")
        .setDescription("View a user's banner.")
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("User whose banner you want to view.")
                .setRequired(false)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser("user") || interaction.user;
        const fullUser = await user.fetch();

        if (!fullUser.banner) {
            return interaction.reply({
                content: `${user.username} doesn't have a banner.`,
                flags: MessageFlags.Ephemeral
            });
        }

        const embed = embeds.base()
            .setTitle(`${user.username}'s Banner`)
            .setImage(fullUser.bannerURL({ size: 1024 }));

        await interaction.reply({
            embeds: [embed]
        });
    }
};
