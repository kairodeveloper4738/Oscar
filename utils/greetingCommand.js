'use strict';

const {
    SlashCommandBuilder,
    ChannelType,
    PermissionFlagsBits,
    MessageFlags,
    TextDisplayBuilder
} = require('discord.js');

const db = require('../services/database');
const welcome = require('../services/welcome');
const embeds = require('./embeds');
const { canManage } = require('./permissions');

// Shared builder for /welcome and /goodbye.
//
// Both commands expose exactly the same subcommands so they are
// easy to learn: channel, message, reset, enable, disable,
// preview, status. They only differ in which settings they touch.

const KINDS = {
    welcome: {
        label: 'Welcome',
        noun: 'welcome message',
        description: 'Set up the message sent when someone joins.',
        channelKey: 'welcome_channel_id',
        enabledKey: 'welcome_enabled',
        messageKey: 'welcome_message',
        defaultMessage: () => welcome.DEFAULT_WELCOME_MESSAGE,
        placeholders: '{user} {username} {server}',
        // Only welcome has the invite tracker preview.
        trackerPreview: true,
        build: (member, cfg, info) => welcome.buildWelcomeCard(member, cfg, info)
    },
    goodbye: {
        label: 'Goodbye',
        noun: 'goodbye message',
        description: 'Set up the message sent when someone leaves.',
        channelKey: 'goodbye_channel_id',
        enabledKey: 'goodbye_enabled',
        messageKey: 'goodbye_message',
        defaultMessage: () => welcome.DEFAULT_GOODBYE_MESSAGE,
        placeholders: '{user} {username} {server} {duration} {reason} {moderator}',
        // Only goodbye can preview a kick or a ban.
        leavePreview: true,
        build: (member, cfg, info) => welcome.buildGoodbyeCard(member, cfg, info)
    }
};

function reply(interaction, content) {
    return interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

// Picks the channel and switches the message on. Shared by
// `/welcome channel`, `/goodbye channel` and the two shortcuts.
async function setChannel(interaction, kindName, command) {
    const kind = KINDS[kindName];
    const guildId = interaction.guild.id;

    const picked = interaction.options.getChannel('channel');
    const channel = interaction.guild.channels.cache.get(picked.id);

    if (!channel?.isTextBased()) {
        return reply(interaction, 'Please choose a text channel in this server.');
    }

    const perms = channel.permissionsFor(interaction.guild.members.me);

    if (!perms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks
    ])) {
        return reply(
            interaction,
            `I need **View Channel**, **Send Messages** and **Embed Links** in ${channel} first.`
        );
    }

    // Setting a channel is all it takes to switch the message on.
    db.setGuild(guildId, kind.channelKey, channel.id);
    db.setGuild(guildId, kind.enabledKey, 1);

    return reply(
        interaction,
        `${kind.label} messages will now be sent in ${channel}. ` +
        `Use \`${command} preview\` to see how they look.`
    );
}

function create(kindName) {
    const kind = KINDS[kindName];
    const command = `/${kindName}`;

    const data = new SlashCommandBuilder()
            .setName(kindName)
            .setDescription(kind.description)

            .addSubcommand(sub => sub
                .setName('channel')
                .setDescription(`Choose where the ${kind.noun} is sent.`)
                .addChannelOption(option => option
                    .setName('channel')
                    .setDescription('Text channel to post in.')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setRequired(true)))

            .addSubcommand(sub => sub
                .setName('message')
                .setDescription(`Change the text of the ${kind.noun}.`)
                .addStringOption(option => option
                    .setName('text')
                    .setDescription(`Placeholders: ${kind.placeholders}`)
                    .setRequired(true)
                    .setMaxLength(1000)))

            .addSubcommand(sub => sub
                .setName('reset')
                .setDescription(`Go back to the default ${kind.noun} text.`))

            .addSubcommand(sub => sub
                .setName('enable')
                .setDescription(`Turn the ${kind.noun} back on.`))

            .addSubcommand(sub => sub
                .setName('disable')
                .setDescription(`Turn the ${kind.noun} off without losing your settings.`))

            .addSubcommand(sub => {
                sub
                    .setName('preview')
                    .setDescription(`See what the ${kind.noun} looks like (only you can see it).`);

                if (kind.leavePreview) {
                    sub.addStringOption(option => option
                        .setName('type')
                        .setDescription('How the member leaves in the preview (default: on their own).')
                        .addChoices(
                            { name: 'Left on their own', value: 'left' },
                            { name: 'Kicked', value: 'kick' },
                            { name: 'Banned', value: 'ban' }
                        ));
                }

                return sub;
            })

            .addSubcommand(sub => sub
                .setName('status')
                .setDescription(`View the current ${kind.noun} settings.`))

            .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

    if (kind.trackerPreview) {
        data.addSubcommand(sub => sub
            .setName('preview-tracker')
            .setDescription(`Test the ${kind.noun} with the invite tracker line. Everyone in the channel can see it.`));
    }

    return {
        data,

        async execute(interaction) {
            if (!interaction.guild) {
                return reply(interaction, 'This command can only be used in a server.');
            }

            if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
                return reply(interaction, `You need the Manage Server permission to use \`${command}\`.`);
            }

            const guildId = interaction.guild.id;
            const sub = interaction.options.getSubcommand();

            // Channel
            if (sub === 'channel') {
                return setChannel(interaction, kindName, command);
            }

            // Message
            if (sub === 'message') {
                db.setGuild(guildId, kind.messageKey, interaction.options.getString('text'));
                return reply(interaction, `${kind.label} message updated. Use \`${command} preview\` to check it.`);
            }

            // Reset
            if (sub === 'reset') {
                db.setGuild(guildId, kind.messageKey, null);
                return reply(interaction, `${kind.label} message reset to the default.`);
            }

            // Enable / disable
            if (sub === 'enable') {
                if (!db.guild(guildId)[kind.channelKey]) {
                    return reply(interaction, `Pick a channel first with \`${command} channel\`.`);
                }

                db.setGuild(guildId, kind.enabledKey, 1);
                return reply(interaction, `${kind.label} messages are on.`);
            }

            if (sub === 'disable') {
                db.setGuild(guildId, kind.enabledKey, 0);
                return reply(interaction, `${kind.label} messages are off.`);
            }

            // Preview
            if (sub === 'preview' || sub === 'preview-tracker') {
                const cfg = db.guild(guildId);
                const tracker = sub === 'preview-tracker';

                // The normal preview is the plain card, only visible to
                // whoever ran it. The tracker test is posted in the
                // channel for everyone to see, with the invite line and
                // whoever ran the command as the inviter. Nobody is
                // pinged by it.
                let info = tracker
                    ? {
                        invite: {
                            inviterId: interaction.member.id,
                            invites: Math.max(1, db.inviteCount(guildId, interaction.member.id)),
                            code: 'preview',
                            uses: 1
                        }
                    }
                    : {};

                if (kind.leavePreview) {
                    info = welcome.previewLeaveInfo(
                        interaction.member,
                        interaction.options.getString?.('type') || 'left',
                        interaction.member.id
                    );
                }

                const components = [kind.build(interaction.member, cfg, info)];

                if (!tracker && !(cfg[kind.channelKey] && cfg[kind.enabledKey])) {
                    components.push(
                        new TextDisplayBuilder().setContent(
                            `-# Preview only. Nothing is being sent yet. Use \`${command} channel\` to turn it on.`
                        )
                    );
                }

                return interaction.reply({
                    components,
                    flags: tracker
                        ? MessageFlags.IsComponentsV2
                        : MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
                    allowedMentions: { parse: [] }
                });
            }

            // Status
            const cfg = db.guild(guildId);
            const channelId = cfg[kind.channelKey];

            return interaction.reply({
                embeds: [
                    embeds.card({
                        title: `${kind.label} settings`,
                        color: embeds.COLORS.neutral,
                        fields: [
                            {
                                name: 'Status',
                                value: channelId && cfg[kind.enabledKey] ? 'On' : 'Off',
                                inline: true
                            },
                            {
                                name: 'Channel',
                                value: channelId ? `<#${channelId}>` : `Not set. Use \`${command} channel\``,
                                inline: true
                            },
                            {
                                name: 'Message',
                                value: cfg[kind.messageKey]
                                    ? cfg[kind.messageKey]
                                    : `Default: ${kind.defaultMessage()}`
                            },
                            {
                                name: 'Placeholders',
                                value: `\`${kind.placeholders.split(' ').join('` `')}\``
                            }
                        ]
                    })
                ],
                flags: MessageFlags.Ephemeral
            });
        }
    };
}

// One-option shortcut such as /welcomer-channel or /leaver-channel.
// It only touches its own feature.
function createChannelCommand(kindName, commandName, description) {
    const kind = KINDS[kindName];

    return {
        data: new SlashCommandBuilder()
            .setName(commandName)
            .setDescription(description)
            .addChannelOption(option => option
                .setName('channel')
                .setDescription('Text channel to post in.')
                .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                .setRequired(true))
            .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

        meta: {
            category: 'Server Management',
            staffOnly: true,
            usage: `/${commandName} <channel>`,
            examples: [`/${commandName} channel:#general`],
            relatedCommands: [kindName]
        },

        async execute(interaction) {
            if (!interaction.guild) {
                return reply(interaction, 'This command can only be used in a server.');
            }

            if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
                return reply(interaction, `You need the Manage Server permission to use \`/${commandName}\`.`);
            }

            return setChannel(interaction, kindName, `/${kindName}`);
        }
    };
}

module.exports = { create, createChannelCommand };
