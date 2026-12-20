'use strict';

// Small lookups used by the text commands: bot statistics, the invite
// link, the first message of a channel and the members of a role.

const { version: discordVersion, PermissionFlagsBits, PermissionsBitField, OAuth2Scopes } = require('discord.js');

const embeds = require('../utils/embeds');
const { formatDuration } = require('../utils/time');
const { version } = require('../package.json');

const F = PermissionFlagsBits;
const LIST_LIMIT = 40;

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const megabytes = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function botInfoEmbed(client) {
    const servers = client.guilds.cache;
    const members = servers.reduce((sum, guild) => sum + (guild.memberCount || 0), 0);
    const commands = client.commands?.filter(c => c.internal !== true).size ?? 0;

    return embeds.card({
        title: client.user.username,
        description: 'Moderation, security and server management.',
        thumbnail: client.user.displayAvatarURL({ size: 256 }),
        fields: [
            { name: 'Servers', value: servers.size.toLocaleString(), inline: true },
            { name: 'Members', value: members.toLocaleString(), inline: true },
            { name: 'Commands', value: String(commands), inline: true },
            { name: 'Uptime', value: formatDuration(client.uptime || 0), inline: true },
            { name: 'Latency', value: `${Math.round(client.ws.ping)} ms`, inline: true },
            { name: 'Memory', value: megabytes(process.memoryUsage().rss), inline: true },
            { name: 'Version', value: `${version}`, inline: true },
            { name: 'Node.js', value: process.version, inline: true },
            { name: 'discord.js', value: discordVersion, inline: true }
        ]
    });
}

// What the moderation, security, ticket and voice features need.
const INVITE_PERMISSIONS = [
    F.ViewChannel, F.SendMessages, F.SendMessagesInThreads, F.EmbedLinks, F.AttachFiles,
    F.ReadMessageHistory, F.AddReactions, F.UseExternalEmojis, F.ManageMessages, F.PinMessages,
    F.ManageChannels, F.ManageRoles, F.ManageNicknames, F.ManageGuild, F.ManageGuildExpressions,
    F.CreateGuildExpressions, F.KickMembers, F.BanMembers, F.ModerateMembers, F.ViewAuditLog,
    F.CreateInstantInvite, F.Connect, F.MoveMembers, F.ManageEvents
];

/** BOT_INVITE_URL if it is set, otherwise a link built from the bot's own ID. */
function inviteUrl(client) {
    if (process.env.BOT_INVITE_URL) return process.env.BOT_INVITE_URL;

    return client.generateInvite({
        scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
        permissions: new PermissionsBitField(INVITE_PERMISSIONS)
    });
}

/** The oldest message in a channel: the single message after ID 0. */
async function findFirstMessage(channel) {
    const fetched = await channel.messages.fetch({ after: '0', limit: 1 });
    return fetched.first() ?? null;
}

function firstMessageEmbed(message) {
    const text = message.content ? clip(message.content, 300) : '*No text, only an attachment or embed.*';

    return embeds.card({
        title: `First message in #${message.channel.name}`,
        description: `${text}\n\n[Jump to message](${message.url})`,
        fields: [
            { name: 'Sent by', value: `${message.author}`, inline: true },
            { name: 'Sent', value: `<t:${Math.floor(message.createdTimestamp / 1000)}:F>`, inline: true }
        ]
    });
}

/** A role from a mention, an ID or (case-insensitively) its name. */
function findRole(guild, text) {
    const value = String(text ?? '').trim();
    const id = /^<@&(\d{17,20})>$/.exec(value)?.[1] ?? (/^\d{17,20}$/.test(value) ? value : null);

    if (id) return guild.roles.cache.get(id) ?? null;

    const wanted = value.replace(/^@/, '').toLowerCase();
    return wanted ? guild.roles.cache.find(r => r.name.toLowerCase() === wanted) ?? null : null;
}

async function roleMembersEmbed(guild, role) {
    // Without this the list only holds members the bot has already seen.
    await guild.members.fetch().catch(() => null);

    const members = [...role.members.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
    const shown = members.slice(0, LIST_LIMIT).map(m => `${m}`).join('\n');
    const more = members.length > LIST_LIMIT ? `\n…and ${members.length - LIST_LIMIT} more` : '';

    return embeds.card({
        title: `${role.name} (${members.length.toLocaleString()})`,
        description: members.length ? shown + more : 'Nobody has this role.',
        color: role.color || undefined
    });
}

module.exports = { botInfoEmbed, inviteUrl, findFirstMessage, firstMessageEmbed, findRole, roleMembersEmbed };
