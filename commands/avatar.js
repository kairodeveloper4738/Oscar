const {
    SlashCommandBuilder
} = require("discord.js");

const embeds = require("../utils/embeds");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("avatar")
        .setDescription("View a user's avatar.")
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("The user whose avatar you want to view.")
                .setRequired(false)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser("user") || interaction.user;

        const embed = embeds.base()
            .setTitle(`${user.username}'s Avatar`)
            .setImage(user.displayAvatarURL({ dynamic: true, size: 1024 }));

        await interaction.reply({
            embeds: [embed]
        });
    }
};
