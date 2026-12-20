'use strict';

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const voiceDb = require('../services/voiceDb');
const voiceHub = require('../services/voiceHub');

function currentChannel(interaction) {
    const voiceState = interaction.member?.voice;
    if (!voiceState?.channelId) return null;

    const record = voiceDb.getChannel(voiceState.channelId);
    if (!record) return null;

    return { record, channel: interaction.guild.channels.cache.get(voiceState.channelId) };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('voice')
        .setDescription('Manage your dynamic voice channel.')
        .addSubcommand(sub => sub.setName('rename').setDescription('Rename your voice channel.')
            .addStringOption(opt => opt.setName('name').setDescription('New channel name').setRequired(true).setMaxLength(100)))
        .addSubcommand(sub => sub.setName('limit').setDescription('Set the user limit.')
            .addIntegerOption(opt => opt.setName('limit').setDescription('0 for unlimited').setMinValue(0).setMaxValue(99).setRequired(true)))
        .addSubcommand(sub => sub.setName('lock').setDescription('Lock your channel.'))
        .addSubcommand(sub => sub.setName('unlock').setDescription('Unlock your channel.'))
        .addSubcommand(sub => sub.setName('claim').setDescription('Claim ownership of your current channel.'))
        .addSubcommand(sub => sub.setName('transfer').setDescription('Transfer ownership to another member.')
            .addUserOption(opt => opt.setName('user').setDescription('New owner').setRequired(true)))
        .addSubcommand(sub => sub.setName('kick').setDescription('Remove a member from your channel.')
            .addUserOption(opt => opt.setName('user').setDescription('Member to remove').setRequired(true)))
        .addSubcommand(sub => sub.setName('block').setDescription('Block a member from your channel.')
            .addUserOption(opt => opt.setName('user').setDescription('Member to block').setRequired(true)))
        .addSubcommand(sub => sub.setName('unblock').setDescription('Unblock a member.')
            .addUserOption(opt => opt.setName('user').setDescription('Member to unblock').setRequired(true)))
        .addSubcommand(sub => sub.setName('invite').setDescription('Invite a member to your locked channel.')
            .addUserOption(opt => opt.setName('user').setDescription('Member to invite').setRequired(true)))
        .addSubcommand(sub => sub.setName('close').setDescription('Delete your channel immediately.'))
        .addSubcommand(sub => sub.setName('panel').setDescription('Resend the control panel in this channel.'))
        .addSubcommand(sub => sub.setName('stats').setDescription('View your dynamic voice statistics.')),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'stats') {
            const stats = voiceDb.stats(interaction.guildId, interaction.user.id);
            const hours = (stats.seconds_spent / 3600).toFixed(1);

            return interaction.reply({
                content: `You have created **${stats.channels_created}** channel(s) and spent roughly **${hours}h** in dynamic voice channels.`,
                flags: MessageFlags.Ephemeral
            });
        }

        const found = currentChannel(interaction);

        if (!found || !found.channel) {
            return interaction.reply({
                content: 'You need to be in a dynamic voice channel to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const { record, channel } = found;

        const managed = interaction.user.id === record.owner_id
            || interaction.member.permissions.has('ManageChannels')
            || (voiceDb.getSettings(interaction.guildId).moderator_role_id
                && interaction.member.roles.cache.has(voiceDb.getSettings(interaction.guildId).moderator_role_id));

        if (sub !== 'claim' && !managed) {
            return interaction.reply({ content: 'Only the channel owner or a moderator can do that.', flags: MessageFlags.Ephemeral });
        }

        switch (sub) {

            case 'rename': {
                const name = interaction.options.getString('name');
                await channel.setName(name.slice(0, 100));
                return interaction.reply({ content: `Channel renamed to **${name}**.`, flags: MessageFlags.Ephemeral });
            }

            case 'limit': {
                const limit = interaction.options.getInteger('limit');
                await channel.setUserLimit(limit);
                return interaction.reply({ content: `User limit set to ${limit || 'unlimited'}.`, flags: MessageFlags.Ephemeral });
            }

            case 'lock': {
                await voiceHub.applyLock(channel, true);
                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: 'Channel locked.', flags: MessageFlags.Ephemeral });
            }

            case 'unlock': {
                await voiceHub.applyLock(channel, false);
                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: 'Channel unlocked.', flags: MessageFlags.Ephemeral });
            }

            case 'claim': {
                const ownerPresent = channel.members.has(record.owner_id);

                if (ownerPresent) {
                    return interaction.reply({ content: 'The current owner is still in the channel.', flags: MessageFlags.Ephemeral });
                }

                if (!channel.members.has(interaction.user.id)) {
                    return interaction.reply({ content: 'You must be in the channel to claim it.', flags: MessageFlags.Ephemeral });
                }

                voiceDb.setOwner(channel.id, interaction.user.id);
                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: 'You are now the owner of this channel.', flags: MessageFlags.Ephemeral });
            }

            case 'transfer': {
                const user = interaction.options.getUser('user');
                const member = interaction.guild.members.cache.get(user.id);

                if (!member || member.voice.channelId !== channel.id) {
                    return interaction.reply({ content: 'That member must be in the channel.', flags: MessageFlags.Ephemeral });
                }

                voiceDb.setOwner(channel.id, user.id);

                await channel.permissionOverwrites.edit(user.id, {
                    ViewChannel: true, Connect: true, ManageChannels: true, MoveMembers: true
                }).catch(() => {});

                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: `Ownership transferred to ${user}.`, flags: MessageFlags.Ephemeral });
            }

            case 'kick': {
                const user = interaction.options.getUser('user');
                const member = interaction.guild.members.cache.get(user.id);

                if (member?.voice?.channelId === channel.id) {
                    await member.voice.setChannel(null).catch(() => {});
                    return interaction.reply({ content: `Removed ${user} from the channel.`, flags: MessageFlags.Ephemeral });
                }

                return interaction.reply({ content: 'That member is not in your channel.', flags: MessageFlags.Ephemeral });
            }

            case 'block': {
                const user = interaction.options.getUser('user');
                voiceDb.blockUser(channel.id, user.id);

                await channel.permissionOverwrites.edit(user.id, { ViewChannel: false, Connect: false }).catch(() => {});

                const member = interaction.guild.members.cache.get(user.id);
                if (member?.voice?.channelId === channel.id) {
                    await member.voice.setChannel(null).catch(() => {});
                }

                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: `Blocked ${user}.`, flags: MessageFlags.Ephemeral });
            }

            case 'unblock': {
                const user = interaction.options.getUser('user');
                voiceDb.unblockUser(channel.id, user.id);
                await channel.permissionOverwrites.delete(user.id).catch(() => {});
                await voiceHub.refreshPanel(interaction.guild, voiceDb.getChannel(channel.id));
                return interaction.reply({ content: `Unblocked ${user}.`, flags: MessageFlags.Ephemeral });
            }

            case 'invite': {
                const user = interaction.options.getUser('user');
                await channel.permissionOverwrites.edit(user.id, { ViewChannel: true, Connect: true }).catch(() => {});
                return interaction.reply({ content: `Invited ${user}.`, flags: MessageFlags.Ephemeral });
            }

            case 'close': {
                await interaction.reply({ content: 'Closing channel...', flags: MessageFlags.Ephemeral });
                return voiceHub.cleanupChannel(interaction.guild, channel.id);
            }

            case 'panel': {
                const payload = voiceHub.buildPanel(record, interaction.guild);
                const message = await interaction.channel.send(payload);
                voiceDb.setPanelMessage(channel.id, message.id);
                return interaction.reply({ content: 'Panel posted.', flags: MessageFlags.Ephemeral });
            }
        }
    }
};
