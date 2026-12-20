const { MessageFlags } = require('discord.js');
const {
    SlashCommandBuilder,
    ChannelType,
    PermissionsBitField
} = require("discord.js");

const embeds = require("../utils/embeds");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("channelinfo")
        .setDescription("Display detailed information about a Discord channel.")
        .addChannelOption(option =>
            option
                .setName("channel")
                .setDescription("The channel you want to inspect.")
                .setRequired(false)
        ),

    async execute(interaction) {
        const channel =
            interaction.options.getChannel("channel") ||
            interaction.channel;

        if (!channel) {
            return interaction.reply({
                content: "Unable to find that channel.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Channel type

        const channelTypes = {
            [ChannelType.GuildText]: "Text",
            [ChannelType.GuildVoice]: "Voice",
            [ChannelType.GuildCategory]: "Category",
            [ChannelType.GuildAnnouncement]: "Announcement",
            [ChannelType.AnnouncementThread]: "Announcement Thread",
            [ChannelType.PublicThread]: "Public Thread",
            [ChannelType.PrivateThread]: "Private Thread",
            [ChannelType.GuildStageVoice]: "Stage",
            [ChannelType.GuildForum]: "Forum",
            [ChannelType.GuildMedia]: "Media",
            [ChannelType.DM]: "Direct Message",
            [ChannelType.GroupDM]: "Group DM"
        };

        const type =
            channelTypes[channel.type] || "Unknown";

        // Fields

        const fields = [
            { name: "Channel", value: `${channel}`, inline: true },
            { name: "Type", value: type, inline: true },
            { name: "ID", value: `\`${channel.id}\``, inline: true }
        ];

        if (channel.createdTimestamp) {
            const timestamp =
                Math.floor(channel.createdTimestamp / 1000);

            fields.push({
                name: "Created",
                value: `<t:${timestamp}:F> (<t:${timestamp}:R>)`,
                inline: false
            });
        }

        if (typeof channel.rawPosition === "number") {
            fields.push({
                name: "Position",
                value: String(channel.rawPosition),
                inline: true
            });
        }

        if (channel.parent) {
            fields.push({
                name: "Category",
                value: `${channel.parent}`,
                inline: true
            });
        } else if (
            channel.guild &&
            channel.type !== ChannelType.GuildCategory
        ) {
            fields.push({
                name: "Category",
                value: "None",
                inline: true
            });
        }

        if (
            "topic" in channel &&
            channel.topic
        ) {
            fields.push({
                name: "Topic",
                value:
                    channel.topic.length > 1024
                        ? `${channel.topic.slice(0, 1021)}...`
                        : channel.topic,
                inline: false
            });
        }

        if (
            "rateLimitPerUser" in channel &&
            typeof channel.rateLimitPerUser === "number"
        ) {
            fields.push({
                name: "Slowmode",
                value:
                    channel.rateLimitPerUser > 0
                        ? `${channel.rateLimitPerUser}s`
                        : "Disabled",
                inline: true
            });
        }

        if (
            "nsfw" in channel &&
            typeof channel.nsfw === "boolean"
        ) {
            fields.push({
                name: "NSFW",
                value: channel.nsfw ? "Enabled" : "Disabled",
                inline: true
            });
        }

        if (
            channel.type === ChannelType.GuildVoice ||
            channel.type === ChannelType.GuildStageVoice
        ) {
            const bitrate =
                channel.bitrate
                    ? `${Math.round(channel.bitrate / 1000)} kbps`
                    : "Unknown";

            const userLimit =
                channel.userLimit > 0
                    ? `${channel.userLimit} users`
                    : "Unlimited";

            fields.push({
                name: "Voice",
                value:
                    `Bitrate: ${bitrate}\n` +
                    `User limit: ${userLimit}\n` +
                    `Members: ${channel.members?.size || 0}`,
                inline: false
            });
        }

        if (channel.isThread?.()) {
            const archiveDuration =
                channel.autoArchiveDuration
                    ? `${channel.autoArchiveDuration} minutes`
                    : "Unknown";

            fields.push({
                name: "Thread",
                value:
                    `Archived: ${channel.archived ? "Yes" : "No"}\n` +
                    `Locked: ${channel.locked ? "Yes" : "No"}\n` +
                    `Auto archive: ${archiveDuration}\n` +
                    `Members: ${channel.memberCount ?? 0}`,
                inline: false
            });
        }

        if (channel.type === ChannelType.GuildForum) {
            fields.push({
                name: "Forum",
                value:
                    `Threads: ${channel.threads?.cache?.size ?? 0}\n` +
                    `Default auto archive: ${channel.defaultAutoArchiveDuration ?? "Unknown"} minutes\n` +
                    `Default layout: ${channel.defaultForumLayout ?? "Unknown"}`,
                inline: false
            });
        }

        if (
            interaction.guild &&
            channel.permissionOverwrites
        ) {
            const everyoneRole =
                interaction.guild.roles.everyone;

            const permissions =
                channel.permissionsFor(everyoneRole);

            if (permissions) {
                const canView =
                    permissions.has(
                        PermissionsBitField.Flags.ViewChannel
                    );

                const canSend =
                    permissions.has(
                        PermissionsBitField.Flags.SendMessages
                    );

                const canConnect =
                    permissions.has(
                        PermissionsBitField.Flags.Connect
                    );

                fields.push({
                    name: "@everyone Access",
                    value:
                        `View: ${canView ? "Yes" : "No"}\n` +
                        `Send: ${canSend ? "Yes" : "No"}\n` +
                        `Connect: ${canConnect ? "Yes" : "No"}`,
                    inline: true
                });
            }

            fields.push({
                name: "Permission Overwrites",
                value: `${channel.permissionOverwrites.cache.size} configured`,
                inline: true
            });
        }

        if (channel.guild) {
            fields.push({
                name: "Server",
                value: `${channel.guild.name}\n\`${channel.guild.id}\``,
                inline: true
            });
        }

        const embed = embeds.card({
            title: channel.name || "Unnamed Channel",
            fields
        });

        return interaction.reply({
            embeds: [embed]
        });
    }
};
