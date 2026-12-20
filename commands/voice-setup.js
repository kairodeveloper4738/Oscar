'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');

const voiceDb = require('../services/voiceDb');
const voiceHub = require('../services/voiceHub');
const embeds = require('../utils/embeds');

function settingsEmbed(guild, settings) {
    const hub = settings.hub_channel_id ? `<#${settings.hub_channel_id}>` : 'Not set';
    const category = settings.category_id ? `<#${settings.category_id}>` : 'Same as hub channel';
    const modRole = settings.moderator_role_id ? `<@&${settings.moderator_role_id}>` : 'None';
    const logChannel = settings.log_channel_id ? `<#${settings.log_channel_id}>` : 'None';
    const extra = voiceDb.creatorChannels(guild.id);

    return new EmbedBuilder()
        .setColor(embeds.COLORS.neutral)
        .setTitle('Dynamic Voice Configuration')
        .addFields(
            { name: 'Join to Create channel', value: hub, inline: true },
            { name: 'Category', value: category, inline: true },
            { name: 'Moderator role', value: modRole, inline: true },
            { name: 'Name template', value: `\`${settings.name_template}\``, inline: true },
            { name: 'Default user limit', value: `${settings.default_limit || 'Unlimited'}`, inline: true },
            { name: 'Default locked', value: settings.default_locked ? 'Yes' : 'No', inline: true },
            { name: 'Log channel', value: logChannel, inline: true },
            { name: 'Additional creator channels', value: extra.length ? extra.map(id => `<#${id}>`).join(', ') : 'None', inline: false }
        );
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('voice-setup')
        .setDescription('Configure the dynamic (temporary) voice channel system.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub
            .setName('hub')
            .setDescription('Set the "Join to Create" voice channel.')
            .addChannelOption(opt => opt
                .setName('channel')
                .setDescription('Voice channel users join to create their own room')
                .addChannelTypes(ChannelType.GuildVoice)
                .setRequired(true))
            .addChannelOption(opt => opt
                .setName('category')
                .setDescription('Category new channels are created under (defaults to the hub category)')
                .addChannelTypes(ChannelType.GuildCategory)
                .setRequired(false)))
        .addSubcommand(sub => sub
            .setName('add-hub')
            .setDescription('Add an additional "Join to Create" channel (Creator Channels).')
            .addChannelOption(opt => opt
                .setName('channel')
                .setDescription('Extra voice channel that also creates temp rooms')
                .addChannelTypes(ChannelType.GuildVoice)
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('remove-hub')
            .setDescription('Remove an additional creator channel.')
            .addChannelOption(opt => opt
                .setName('channel')
                .setDescription('Creator channel to remove')
                .addChannelTypes(ChannelType.GuildVoice)
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('moderator-role')
            .setDescription('Set the role that can manage every dynamic voice channel.')
            .addRoleOption(opt => opt
                .setName('role')
                .setDescription('Moderator role')
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('name-template')
            .setDescription('Set the default channel name. Use {user} for the owner\'s name.')
            .addStringOption(opt => opt
                .setName('template')
                .setDescription('Example: {user}\'s channel')
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('default-limit')
            .setDescription('Set the default user limit for new channels.')
            .addIntegerOption(opt => opt
                .setName('limit')
                .setDescription('0 for unlimited, up to 99')
                .setMinValue(0)
                .setMaxValue(99)
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('default-lock')
            .setDescription('Set whether new channels start locked.')
            .addBooleanOption(opt => opt
                .setName('locked')
                .setDescription('Start channels locked')
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('log-channel')
            .setDescription('Set a channel for dynamic voice logs.')
            .addChannelOption(opt => opt
                .setName('channel')
                .setDescription('Log channel')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('view')
            .setDescription('View the current dynamic voice configuration.')),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guild = interaction.guild;

        if (sub === 'view') {
            const settings = voiceDb.getSettings(guild.id);
            return interaction.reply({ embeds: [settingsEmbed(guild, settings)], flags: MessageFlags.Ephemeral });
        }

        if (sub === 'hub') {
            const channel = interaction.options.getChannel('channel');
            const category = interaction.options.getChannel('category');

            voiceDb.setSettings(guild.id, {
                hub_channel_id: channel.id,
                category_id: category ? category.id : (channel.parentId || null)
            });

            return interaction.reply({
                content: `${channel} is now the Join to Create channel.`,
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'add-hub') {
            const channel = interaction.options.getChannel('channel');
            voiceDb.addCreatorChannel(guild.id, channel.id);
            return interaction.reply({ content: `${channel} will also create temporary channels.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'remove-hub') {
            const channel = interaction.options.getChannel('channel');
            voiceDb.removeCreatorChannel(guild.id, channel.id);
            return interaction.reply({ content: `${channel} removed from creator channels.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'moderator-role') {
            const role = interaction.options.getRole('role');
            voiceDb.setSettings(guild.id, { moderator_role_id: role.id });
            return interaction.reply({ content: `${role} can now manage every dynamic voice channel.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'name-template') {
            const template = interaction.options.getString('template');
            voiceDb.setSettings(guild.id, { name_template: template });
            return interaction.reply({ content: `Name template set to \`${template}\`.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'default-limit') {
            const limit = interaction.options.getInteger('limit');
            voiceDb.setSettings(guild.id, { default_limit: limit });
            return interaction.reply({ content: `Default user limit set to ${limit || 'unlimited'}.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'default-lock') {
            const locked = interaction.options.getBoolean('locked');
            voiceDb.setSettings(guild.id, { default_locked: locked ? 1 : 0 });
            return interaction.reply({ content: `New channels will start ${locked ? 'locked' : 'unlocked'}.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'log-channel') {
            const channel = interaction.options.getChannel('channel');
            voiceDb.setSettings(guild.id, { log_channel_id: channel.id });
            return interaction.reply({ content: `${channel} set as the dynamic voice log channel.`, flags: MessageFlags.Ephemeral });
        }
    }
};
