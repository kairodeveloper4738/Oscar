'use strict';

// TEXT COMMANDS
//
// Short commands typed in chat, like !avatar or ?userinfo. Out of the box
// both "!" and "?" work and "!" is the one shown in help. A server can
// switch to a single prefix, or its own, on the dashboard.
//
// The prefix is stored in the server settings as a comma separated list
// ("!,?" or just "?"). An empty value means the defaults.
//
// Slash commands stay the main interface. This is the quick way to do the
// things people type all day.

const { PermissionFlagsBits } = require('discord.js');

const db = require('./database');
const snipe = require('./snipe');
const snipeLive = require('./snipeLive');
const leveling = require('./leveling');
const invites = require('./invites');
const expressions = require('./expressions');
const utility = require('./utilityInfo');
const steal = require('./steal');
const tempBans = require('./tempBans');
const commandSettings = require('./commandSettings');
const { createCase } = require('./moderation');
const embeds = require('../utils/embeds');
const { check } = require('../utils/cooldowns');
const { canUseStaff, canManage, assertCanModerateMember, denyMessage } = require('../utils/permissions');
const { parseDuration, formatDuration } = require('../utils/duration');
const time = require('../utils/time');
const log = require('../utils/logger');

const DEFAULT_PREFIXES = ['!', '?'];
const DEFAULT_PREFIX = DEFAULT_PREFIXES[0];
// Servers that never changed the prefix could already be typing .snipe
// from before the defaults changed, so the snipe commands keep answering
// to a dot for them.
const LEGACY_PREFIX = '.';
const COOLDOWN_MS = 2000;
const quiet = { parse: [], repliedUser: false };

const unix = ms => Math.floor(ms / 1000);
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// Prefixes

/** The prefixes a server answers to, main one first. */
function getPrefixes(guildId) {
    const stored = db.guild(guildId)?.prefix;
    if (!stored) return [...DEFAULT_PREFIXES];

    const list = String(stored).split(',').map(p => p.trim()).filter(Boolean);
    return list.length ? list : [...DEFAULT_PREFIXES];
}

/** The prefix shown in help and used in examples. */
function getPrefix(guildId) {
    return getPrefixes(guildId)[0];
}

function usesDefaultPrefixes(guildId) {
    return !db.guild(guildId)?.prefix;
}

// Helpers

const reply = (message, payload) =>
    message.reply({ allowedMentions: quiet, ...(typeof payload === 'string' ? { content: payload } : payload) });

function countArg(args, max) {
    const n = parseInt(args[0], 10);
    return Number.isInteger(n) ? Math.min(Math.max(n, 1), max) : 1;
}

const mentionId = token => /^<@!?(\d{17,20})>$/.exec(token ?? '')?.[1] ?? (/^\d{17,20}$/.test(token ?? '') ? token : null);

/** The user a command points at: a mention, an ID, or the person who typed it. */
async function resolveUser(message, args) {
    const mentioned = message.mentions?.users?.first?.();
    if (mentioned) return mentioned;

    const id = mentionId(args[0]);
    if (id) return (await message.client.users?.fetch?.(id).catch(() => null)) ?? message.author;

    return message.author;
}

async function resolveMember(message, userId) {
    return message.guild.members.cache.get(userId) ?? (await message.guild.members.fetch(userId).catch(() => null));
}

/** Member, user and the remaining words for commands that act on someone. */
async function resolveTarget(message, args) {
    const id = mentionId(args[0]);
    if (!id) return { error: 'Mention a member or give their ID.' };

    const member = await resolveMember(message, id);
    if (!member) return { error: 'That user is not in this server.' };

    return { member, user: member.user, rest: args.slice(1) };
}

async function checkTarget(message, member) {
    const result = await assertCanModerateMember(message.member, member);
    return result.ok ? null : denyMessage(result);
}

function botCan(message, flag) {
    return !!message.guild.members.me?.permissions?.has(flag);
}

const who = message => message.author.tag ?? message.author.username;

// Commands
//
// names:      what people type; the first one is the main name
// group:      where it shows up in !help
// usage:      shown in !help, without the prefix
// staffOnly:  needs the staff check
// permission: a Discord permission that is also required
// legacyDot:  also answers to "." on servers using the default prefixes

const COMMANDS = [
    // General
    {
        names: ['help', 'commands'],
        group: 'General',
        usage: 'help',
        summary: 'Show the text commands.',
        async run(message) {
            const prefixes = getPrefixes(message.guild.id);
            const main = prefixes[0];
            const staff = canUseStaff(message.member);
            const groups = new Map();

            for (const command of COMMANDS) {
                if (command.staffOnly && !staff) continue;
                if (command.permission && !canManage(message.member, command.permission)) continue;
                if (!groups.has(command.group)) groups.set(command.group, []);
                groups.get(command.group).push(`\`${main}${command.usage}\` ${command.summary}`);
            }

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Text commands',
                    description:
                        `${prefixes.length > 1 ? `Use ${prefixes.map(p => `\`${p}\``).join(' or ')} before a command.` : `Use \`${main}\` before a command.`}\n` +
                        'Every feature is also available as a slash command. Type `/` to browse them, or use `/help`.',
                    fields: [...groups].map(([name, lines]) => ({ name, value: clip(lines.join('\n'), 1024) }))
                })]
            });
        }
    },
    {
        names: ['ping'],
        group: 'General',
        usage: 'ping',
        summary: 'Check the bot\'s latency.',
        async run(message) {
            return reply(message, {
                embeds: [embeds.card({
                    title: 'Pong',
                    fields: [{ name: 'Latency', value: `${Math.round(message.client.ws.ping)} ms`, inline: true }]
                })]
            });
        }
    },
    {
        names: ['uptime'],
        group: 'General',
        usage: 'uptime',
        summary: 'How long the bot has been running.',
        async run(message) {
            const client = message.client;

            return reply(message, {
                embeds: [embeds.card({
                    title: `${client.user?.username ?? 'Bot'} status`,
                    fields: [
                        { name: 'Uptime', value: time.formatDuration(client.uptime || 0), inline: true },
                        { name: 'Servers', value: (client.guilds?.cache?.size ?? 0).toLocaleString(), inline: true },
                        { name: 'Latency', value: `${Math.round(client.ws.ping)} ms`, inline: true }
                    ]
                })]
            });
        }
    },
    {
        names: ['botinfo', 'about', 'stats'],
        group: 'General',
        usage: 'botinfo',
        summary: 'Statistics about the bot.',
        async run(message) {
            return reply(message, { embeds: [utility.botInfoEmbed(message.client)] });
        }
    },
    {
        names: ['invite'],
        group: 'General',
        usage: 'invite',
        summary: 'Add the bot to another server.',
        async run(message) {
            return reply(message, `Add me to a server: <${utility.inviteUrl(message.client)}>`);
        }
    },

    // Members and server
    {
        names: ['avatar', 'av', 'pfp'],
        group: 'Members',
        usage: 'avatar [user]',
        summary: 'Show someone\'s avatar.',
        async run(message, args) {
            const user = await resolveUser(message, args);

            return reply(message, {
                embeds: [embeds.base().setTitle(`${user.username}'s avatar`).setImage(user.displayAvatarURL({ size: 1024 }))]
            });
        }
    },
    {
        names: ['banner'],
        group: 'Members',
        usage: 'banner [user]',
        summary: 'Show someone\'s profile banner.',
        async run(message, args) {
            const user = await resolveUser(message, args);
            const full = await user.fetch().catch(() => null);

            if (!full?.banner) return reply(message, `${user.username} does not have a banner.`);

            return reply(message, {
                embeds: [embeds.base().setTitle(`${user.username}'s banner`).setImage(full.bannerURL({ size: 1024 }))]
            });
        }
    },
    {
        names: ['userinfo', 'ui', 'whois'],
        group: 'Members',
        usage: 'userinfo [user]',
        summary: 'Details about a member.',
        async run(message, args) {
            const user = await resolveUser(message, args);
            const member = await resolveMember(message, user.id);
            const { _internals } = require('../commands/userinfo');

            return reply(message, { embeds: [_internals.buildEmbed({ guild: message.guild, user, member })] });
        }
    },
    {
        names: ['serverinfo', 'si'],
        group: 'Members',
        usage: 'serverinfo',
        summary: 'Details about this server.',
        async run(message) {
            const { _internals } = require('../commands/serverinfo');
            return reply(message, { embeds: [_internals.buildEmbed(message.guild)] });
        }
    },
    {
        names: ['membercount', 'mc'],
        group: 'Members',
        usage: 'membercount',
        summary: 'How many members the server has.',
        async run(message) {
            return reply(message, {
                embeds: [embeds.card({
                    title: `${message.guild.name} members`,
                    description: message.guild.memberCount.toLocaleString()
                })]
            });
        }
    },
    {
        names: ['rank', 'level'],
        group: 'Members',
        usage: 'rank [user]',
        summary: 'Level and XP.',
        async run(message, args) {
            const user = await resolveUser(message, args);
            const p = leveling.progress(message.guild.id, user.id);

            return reply(message, {
                embeds: [embeds.card({
                    title: user.username,
                    thumbnail: user.displayAvatarURL(),
                    fields: [
                        { name: 'Rank', value: `#${p.rank}`, inline: true },
                        { name: 'Level', value: String(p.level), inline: true },
                        { name: 'XP', value: `${p.xp} / ${p.need}`, inline: true },
                        { name: 'Messages', value: String(p.messages), inline: true }
                    ]
                })]
            });
        }
    },
    {
        names: ['invites', 'i'],
        group: 'Members',
        usage: 'invites [user]',
        summary: 'How many people someone invited.',
        async run(message, args) {
            const user = await resolveUser(message, args);
            const s = invites.stats(message.guild.id, user.id);

            return reply(message, {
                embeds: [embeds.card({
                    title: user.username,
                    description: `Joined: ${s.joins}\nStill in the server: ${s.active}\nLeft: ${s.left}\nRejoined: ${s.rejoins}`,
                    thumbnail: user.displayAvatarURL()
                })]
            });
        }
    },

    {
        names: ['inrole'],
        group: 'Members',
        usage: 'inrole <role>',
        summary: 'Who has a role.',
        async run(message, args) {
            const role = message.mentions?.roles?.first?.() ?? utility.findRole(message.guild, args.join(' '));

            if (!role) return reply(message, 'Mention a role, or give its name or ID.');
            if (role.id === message.guild.id) return reply(message, 'Everyone has the @everyone role. Pick a different one.');

            return reply(message, { embeds: [await utility.roleMembersEmbed(message.guild, role)] });
        }
    },
    {
        names: ['firstmessage', 'first'],
        group: 'Members',
        usage: 'firstmessage',
        summary: 'Jump to the first message in this channel.',
        async run(message) {
            const first = await utility.findFirstMessage(message.channel).catch(() => null);
            if (!first) return reply(message, 'I could not read the history of this channel.');

            return reply(message, { embeds: [utility.firstMessageEmbed(first)] });
        }
    },

    // Emojis and stickers
    {
        names: ['steal', 'addemoji'],
        group: 'Emojis',
        usage: 'steal <emoji> [name]',
        summary: 'Copy an emoji or sticker. Works as a reply too.',
        permission: PermissionFlagsBits.ManageGuildExpressions,
        async run(message, args) {
            const guild = message.guild;
            const member = message.member;
            const text = args.join(' ');
            const pasted = expressions.parseEmojis(text);

            // A trailing plain word is the new name: "!steal <emoji> party"
            const last = args[args.length - 1];
            const wantsName = args.length > 0 && !/[<>/]/.test(last) && !/^\d{17,20}$/.test(last);
            const name = wantsName && (pasted.length === 1 || message.reference || message.stickers?.size) ? last : null;

            if (message.reference) {
                const original = await message.fetchReference().catch(() => null);
                if (!original) return reply(message, 'I could not load the message you replied to.');

                return reply(message, await steal.stealFromMessage({ guild, member, source: original, name }));
            }

            if (message.stickers?.size) {
                return reply(message, await steal.stealFromMessage({ guild, member, source: message, name }));
            }

            if (!text) {
                return reply(message, 'Reply to a message with an emoji or sticker, or paste the emoji after the command.');
            }

            return reply(message, await steal.stealEmoji({
                guild,
                client: message.client,
                member,
                channel: message.channel,
                source: pasted.length ? text : args[0],
                name
            }));
        }
    },
    {
        names: ['enlarge', 'jumbo'],
        group: 'Emojis',
        usage: 'enlarge <emoji>',
        summary: 'Show an emoji as a big image.',
        async run(message, args) {
            let emoji = expressions.parseEmojis(args.join(' '))[0] ?? expressions.parseEmojiLink(args[0]);

            if (!emoji && message.reference) {
                const original = await message.fetchReference().catch(() => null);
                emoji = original ? expressions.collectFromMessage(original).emojis[0] : null;
            }

            if (!emoji) return reply(message, 'Paste a custom emoji, or reply to a message that has one.');

            const url = expressions.emojiUrl(emoji.id, emoji.animated, 512);

            return reply(message, {
                embeds: [embeds.base().setTitle(emoji.name ? `:${emoji.name}:` : 'Emoji').setDescription(`[Open original](${url})`).setImage(url)]
            });
        }
    },
    {
        names: ['emojis', 'emojilist'],
        group: 'Emojis',
        usage: 'emojis',
        summary: 'List this server\'s emojis.',
        async run(message) {
            const pages = steal.listEmbeds(message.guild);
            if (!pages.length) return reply(message, 'This server does not have any emojis yet.');

            return reply(message, { embeds: pages });
        }
    },

    // Staff: snipe
    {
        names: ['snipe', 's'],
        group: 'Staff',
        usage: 'snipe [n]',
        summary: 'Messages deleted in this channel today.',
        staffOnly: true,
        legacyDot: true,
        async run(message, args) {
            const { rows } = snipe.getDeleted(message.guild.id, { all: true });
            const here = rows.filter(r => r.channel_id === message.channel.id).slice(0, countArg(args, snipe.MAX_COUNT));

            if (!here.length) return reply(message, 'Nothing was deleted in this channel today.');

            const { _internals } = require('../commands/snipe');
            if (here.length === 1) return reply(message, { embeds: [_internals.buildSingleEmbed(here[0])] });

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Deleted messages',
                    description: clip(here.map((row, i) => _internals.buildBlock(row, i + 1)).join('\n\n'), 4000),
                    color: embeds.COLORS.neutral
                })]
            });
        }
    },
    {
        names: ['editsnipe', 'es'],
        group: 'Staff',
        usage: 'editsnipe [n]',
        summary: 'Recent edits in this channel.',
        staffOnly: true,
        legacyDot: true,
        async run(message, args) {
            const entries = snipeLive.get('edit', message.channel.id, countArg(args, snipeLive.MAX_PER_CHANNEL));

            if (!entries.length) return reply(message, 'No recent edits in this channel.');

            return reply(message, {
                embeds: [embeds.card({
                    title: entries.length === 1 ? 'Edited message' : 'Edited messages',
                    description: clip(entries.map(e =>
                        `<@${e.authorId}> <t:${unix(e.at)}:R>${e.url ? ` ([jump](${e.url}))` : ''}\n**Before:** ${e.before || '*empty*'}\n**After:** ${e.after || '*empty*'}`
                    ).join('\n\n'), 4000),
                    color: embeds.COLORS.neutral
                })]
            });
        }
    },
    {
        names: ['reactionsnipe', 'rs'],
        group: 'Staff',
        usage: 'reactionsnipe [n]',
        summary: 'Recently removed reactions.',
        staffOnly: true,
        legacyDot: true,
        async run(message, args) {
            const entries = snipeLive.get('reaction', message.channel.id, countArg(args, snipeLive.MAX_PER_CHANNEL));

            if (!entries.length) return reply(message, 'No recently removed reactions in this channel.');

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Removed reactions',
                    description: clip(entries.map(e =>
                        `<@${e.userId}> removed ${e.emoji} <t:${unix(e.at)}:R>${e.url ? ` ([jump](${e.url}))` : ''}`
                    ).join('\n'), 4000),
                    color: embeds.COLORS.neutral
                })]
            });
        }
    },

    // Staff: moderation
    {
        names: ['purge', 'clear'],
        group: 'Staff',
        usage: 'purge <1-100> [user]',
        summary: 'Delete recent messages.',
        staffOnly: true,
        permission: PermissionFlagsBits.ManageMessages,
        async run(message, args) {
            const amount = parseInt(args[0], 10);

            if (!Number.isInteger(amount) || amount < 1 || amount > 100) {
                return reply(message, 'Tell me how many messages to delete, from 1 to 100.');
            }

            if (!botCan(message, PermissionFlagsBits.ManageMessages)) {
                return reply(message, 'I need the Manage Messages permission to do that.');
            }

            const onlyFrom = mentionId(args[1]);

            // The command itself goes first so it is not counted.
            await message.delete().catch(() => {});

            const recent = await message.channel.messages.fetch({ limit: 100 });
            const matching = [...recent.values()]
                .filter(m => m.id !== message.id && (!onlyFrom || m.author.id === onlyFrom))
                .slice(0, amount);

            const deleted = matching.length ? await message.channel.bulkDelete(matching, true).catch(() => null) : null;

            const text = deleted?.size
                ? `Deleted ${deleted.size} message${deleted.size === 1 ? '' : 's'}${onlyFrom ? ` from <@${onlyFrom}>` : ''}.`
                : 'There was nothing I could delete. Messages older than 14 days cannot be bulk deleted.';

            const notice = await message.channel.send({ content: text, allowedMentions: quiet }).catch(() => null);
            if (notice) setTimeout(() => notice.delete().catch(() => {}), 5000).unref?.();
        }
    },
    {
        names: ['kick'],
        group: 'Staff',
        usage: 'kick <member> [reason]',
        summary: 'Remove a member from the server.',
        staffOnly: true,
        permission: PermissionFlagsBits.KickMembers,
        async run(message, args) {
            const target = await resolveTarget(message, args);
            if (target.error) return reply(message, target.error);

            const denied = await checkTarget(message, target.member);
            if (denied) return reply(message, denied);
            if (!target.member.kickable) return reply(message, 'I cannot kick this member. Check my role position and permissions.');

            const reason = target.rest.join(' ').slice(0, 500) || 'No reason provided.';

            try {
                await target.member.kick(`Kicked by ${who(message)}: ${reason}`);
            } catch (error) {
                log.error('Text kick failed', error);
                return reply(message, 'Unable to kick this member.');
            }

            const entry = await createCase(message.guild, target.user.id, message.author.id, 'KICK', reason).catch(() => null);

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Member kicked',
                    description: `**${target.user.username}** has been removed from the server.`,
                    color: embeds.COLORS.danger,
                    fields: [
                        { name: 'Member', value: `${target.user}`, inline: true },
                        { name: 'Moderator', value: `${message.author}`, inline: true },
                        ...(entry ? [{ name: 'Case', value: `#${entry.id}`, inline: true }] : []),
                        { name: 'Reason', value: reason }
                    ]
                })]
            });
        }
    },
    {
        names: ['ban'],
        group: 'Staff',
        usage: 'ban <member> [duration] [reason]',
        summary: 'Ban a member, for a set time if you give one (7d, 12h).',
        staffOnly: true,
        permission: PermissionFlagsBits.BanMembers,
        async run(message, args) {
            const target = await resolveTarget(message, args);
            if (target.error) return reply(message, target.error);

            const denied = await checkTarget(message, target.member);
            if (denied) return reply(message, denied);
            if (!target.member.bannable) return reply(message, 'I cannot ban this member. Check my role position and permissions.');

            let rest = target.rest;
            const durationMs = rest.length ? parseDuration(rest[0]) : null;
            if (durationMs) rest = rest.slice(1);

            const reason = rest.join(' ').slice(0, 500) || 'No reason provided.';

            try {
                await target.member.ban({ reason: `Banned by ${who(message)}: ${reason}` });
            } catch (error) {
                log.error('Text ban failed', error);
                return reply(message, 'Unable to ban this member.');
            }

            const entry = await createCase(message.guild, target.user.id, message.author.id, durationMs ? 'TEMPBAN' : 'BAN', reason, durationMs || 0).catch(() => null);
            if (durationMs) tempBans.add(message.guild.id, target.user.id, Date.now() + durationMs);

            return reply(message, {
                embeds: [embeds.card({
                    title: durationMs ? 'Member temporarily banned' : 'Member banned',
                    description: `**${target.user.username}** has been banned from the server.`,
                    color: embeds.COLORS.danger,
                    fields: [
                        { name: 'Member', value: `${target.user}`, inline: true },
                        { name: 'Moderator', value: `${message.author}`, inline: true },
                        ...(entry ? [{ name: 'Case', value: `#${entry.id}`, inline: true }] : []),
                        ...(durationMs ? [{ name: 'Duration', value: `${formatDuration(durationMs)}, unbanned <t:${unix(Date.now() + durationMs)}:R>` }] : []),
                        { name: 'Reason', value: reason }
                    ]
                })]
            });
        }
    },
    {
        names: ['timeout'],
        group: 'Staff',
        usage: 'timeout <member> <duration> [reason]',
        summary: 'Time a member out (10m, 2h, 1d). Up to 28 days.',
        staffOnly: true,
        permission: PermissionFlagsBits.ModerateMembers,
        async run(message, args) {
            const target = await resolveTarget(message, args);
            if (target.error) return reply(message, target.error);

            const durationMs = parseDuration(target.rest[0], 28 * 86400000);
            if (!durationMs) return reply(message, 'Give me a duration like 10m, 2h or 1d (up to 28 days).');

            const denied = await checkTarget(message, target.member);
            if (denied) return reply(message, denied);
            if (!target.member.moderatable) return reply(message, 'I cannot time out this member. Their top role may be equal to or above mine.');

            const reason = target.rest.slice(1).join(' ').slice(0, 500) || 'No reason provided.';

            try {
                await target.member.timeout(durationMs, `Timeout by ${who(message)}: ${reason}`);
            } catch (error) {
                log.error('Text timeout failed', error);
                return reply(message, 'Unable to time out this member. I need the Moderate Members permission and a high enough role.');
            }

            const entry = await createCase(message.guild, target.user.id, message.author.id, 'TIMEOUT', reason, durationMs).catch(() => null);

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Member timed out',
                    description: `**${target.user.username}** has been timed out.`,
                    color: embeds.COLORS.warning,
                    fields: [
                        { name: 'Member', value: `${target.user}`, inline: true },
                        { name: 'Duration', value: formatDuration(durationMs), inline: true },
                        { name: 'Moderator', value: `${message.author}`, inline: true },
                        ...(entry ? [{ name: 'Case', value: `#${entry.id}`, inline: true }] : []),
                        { name: 'Reason', value: reason }
                    ]
                })]
            });
        }
    },
    {
        names: ['untimeout'],
        group: 'Staff',
        usage: 'untimeout <member> [reason]',
        summary: 'Remove a timeout.',
        staffOnly: true,
        permission: PermissionFlagsBits.ModerateMembers,
        async run(message, args) {
            const target = await resolveTarget(message, args);
            if (target.error) return reply(message, target.error);

            if (!target.member.isCommunicationDisabled?.()) return reply(message, 'That member is not timed out.');

            const denied = await checkTarget(message, target.member);
            if (denied) return reply(message, denied);

            const reason = target.rest.join(' ').slice(0, 500) || 'No reason provided.';

            try {
                await target.member.timeout(null, `Timeout removed by ${who(message)}: ${reason}`);
            } catch (error) {
                log.error('Text untimeout failed', error);
                return reply(message, 'Unable to remove the timeout.');
            }

            const entry = await createCase(message.guild, target.user.id, message.author.id, 'UNTIMEOUT', reason).catch(() => null);

            return reply(message, {
                embeds: [embeds.card({
                    title: 'Timeout removed',
                    description: `**${target.user.username}** can talk again.`,
                    color: embeds.COLORS.success,
                    fields: [
                        { name: 'Member', value: `${target.user}`, inline: true },
                        { name: 'Moderator', value: `${message.author}`, inline: true },
                        ...(entry ? [{ name: 'Case', value: `#${entry.id}`, inline: true }] : [])
                    ]
                })]
            });
        }
    },
    {
        names: ['slowmode', 'sm'],
        group: 'Staff',
        usage: 'slowmode <10s|1m|off>',
        summary: 'Set the slowmode of this channel.',
        staffOnly: true,
        permission: PermissionFlagsBits.ManageChannels,
        async run(message, args) {
            const input = (args[0] || '').toLowerCase();
            const seconds = ['off', '0', 'reset'].includes(input)
                ? 0
                : /^\d+$/.test(input) ? Number(input) : Math.floor((time.parseDuration(input) ?? NaN) / 1000);

            if (!Number.isFinite(seconds) || seconds < 0 || seconds > 21600) {
                return reply(message, 'Use a time up to 6 hours, like 10s, 5m or 1h. `off` turns it off.');
            }

            if (!botCan(message, PermissionFlagsBits.ManageChannels)) {
                return reply(message, 'I need the Manage Channels permission to do that.');
            }

            try {
                await message.channel.setRateLimitPerUser(seconds, `Slowmode set by ${who(message)}`);
            } catch {
                return reply(message, 'I could not change the slowmode in this channel.');
            }

            return reply(message, seconds ? `Slowmode is now ${formatDuration(seconds * 1000)}${seconds < 60 ? ` (${seconds}s)` : ''}.` : 'Slowmode is off.');
        }
    }
];

const byName = new Map();
for (const command of COMMANDS) for (const name of command.names) byName.set(name, command);

/** Which prefix a message starts with, or null. Longer prefixes win. */
function matchPrefix(content, guildId) {
    const own = [...getPrefixes(guildId)].sort((a, b) => b.length - a.length);
    const found = own.find(p => content.startsWith(p));
    if (found) return { prefix: found, legacy: false };

    if (usesDefaultPrefixes(guildId) && content.startsWith(LEGACY_PREFIX)) {
        return { prefix: LEGACY_PREFIX, legacy: true };
    }

    return null;
}

/**
 * Run a text command if the message is one. Resolves true when the
 * message was a command (whether or not it succeeded). Never throws.
 */
async function handle(message) {
    try {
        if (!message.guild || message.author.bot || !message.content) return false;

        const matched = matchPrefix(message.content, message.guild.id);
        if (!matched) return false;

        // "! hello" and a lone "?" are just chat.
        const rest = message.content.slice(matched.prefix.length);
        if (!rest || /^\s/.test(rest)) return false;

        const [name, ...args] = rest.trim().split(/\s+/);
        const command = byName.get((name || '').toLowerCase());
        if (!command || (matched.legacy && !command.legacyDot)) return false;

        // Turned off on the dashboard: stay silent, like any other unknown text.
        if (command.names.some(n => commandSettings.isDisabled(message.guild.id, n))) return true;

        const me = message.guild.members.me;
        const mine = message.channel.permissionsFor?.(me);
        if (mine && !mine.has([PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return true;

        if (command.staffOnly && !canUseStaff(message.member)) return true;
        if (command.permission && !canManage(message.member, command.permission)) return true;

        if (check(`prefix:${message.guild.id}:${message.author.id}`, COOLDOWN_MS)) return true;

        await command.run(message, args);
        return true;
    } catch (error) {
        log.error('Text command failed', error);
        return true;
    }
}

module.exports = {
    DEFAULT_PREFIX,
    DEFAULT_PREFIXES,
    getPrefix,
    getPrefixes,
    usesDefaultPrefixes,
    matchPrefix,
    handle,
    COMMANDS
};
