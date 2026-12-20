const {
    SlashCommandBuilder,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');
const afkService = require('../services/afk');
const log = require('../utils/logger');

const MAX_MESSAGE_LENGTH = 500;

const NICKNAME_NOTE = {
    not_manageable: "I couldn't update your nickname (missing permissions or role hierarchy), but your AFK status is active.",
    api_error: "I couldn't update your nickname due to a Discord error, but your AFK status is active."
};

module.exports = {
    data: new SlashCommandBuilder()
        .setName('afk')
        .setDescription('Set or remove your AFK status.')
        .addSubcommand(sub =>
            sub
                .setName('set')
                .setDescription("Set an AFK status shown when you're mentioned, and display in nickname.")
                .addStringOption(option =>
                    option
                        .setName('message')
                        .setDescription('Message to set')
                        .setMaxLength(MAX_MESSAGE_LENGTH)
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub
                .setName('remove')
                .setDescription('Remove your AFK status.')
        ),

    async execute(interaction) {
        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'set') {
            return handleSet(interaction);
        }

        if (subcommand === 'remove') {
            return handleRemove(interaction);
        }

        return interaction.reply({
            content: 'Unknown AFK subcommand.',
            flags: MessageFlags.Ephemeral
        });
    }
};

async function handleSet(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: 'AFK status can only be set inside a server.',
            flags: MessageFlags.Ephemeral
        });
    }

    const message = interaction.options.getString('message');
    const member = interaction.member;

    let result;

    try {
        result = await afkService.setAfkStatus(member, message);

    } catch (error) {
        log.error(`/afk set failed for ${interaction.user.id}`, error);

        return interaction.reply({
            content: 'Something went wrong while setting your AFK status.',
            flags: MessageFlags.Ephemeral
        });
    }

    const { record, alreadyAfk, nicknameError } = result;

    const embed = embeds.card({
        title: alreadyAfk ? 'AFK message updated' : 'AFK mode enabled',
        description: alreadyAfk
            ? `${interaction.user}, your AFK message has been updated.`
            : `${interaction.user}, you are now AFK.`,
        fields: [
            { name: 'Message', value: record.message, inline: false }
        ]
    });

    if (!alreadyAfk && nicknameError && NICKNAME_NOTE[nicknameError]) {
        embed.addFields({ name: 'Note', value: NICKNAME_NOTE[nicknameError], inline: false });
    }

    return interaction.reply({ embeds: [embed] });
}

async function handleRemove(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: 'AFK status can only be removed inside a server.',
            flags: MessageFlags.Ephemeral
        });
    }

    const member = interaction.member;

    let result;

    try {
        result = await afkService.clearAfk(interaction.guild, interaction.user.id, { member });

    } catch (error) {
        log.error(`/afk remove failed for ${interaction.user.id}`, error);

        return interaction.reply({
            content: 'Something went wrong while removing your AFK status.',
            flags: MessageFlags.Ephemeral
        });
    }

    if (!result) {
        return interaction.reply({
            content: "You're not currently AFK.",
            flags: MessageFlags.Ephemeral
        });
    }

    const embed = embeds.success('Welcome back', `${interaction.user}, your AFK status has been removed.`, {
        fields: [
            { name: 'Previous AFK message', value: result.record.message, inline: false }
        ]
    });

    if (result.nicknameResult?.error && NICKNAME_NOTE[result.nicknameResult.error]) {
        embed.addFields({ name: 'Note', value: NICKNAME_NOTE[result.nicknameResult.error], inline: false });
    }

    return interaction.reply({ embeds: [embed] });
}
