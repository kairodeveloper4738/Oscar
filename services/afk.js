'use strict';

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    MessageFlags
} = require('discord.js');

const db = require('./database');
const embeds = require('../utils/embeds');
const quietHours = require('./quietHours');
const log = require('../utils/logger');
const safe = require('../utils/safe');

// AFK SERVICE
//
// Owns everything the AFK feature needs: persisted state (via
// services/database.js), nickname prefixing/restoration, mention
// detection, and the "Leave a message" / "Tell me when they are
// back" buttons + modal. commands/afk.js only handles the
// slash-command UX; events/messageCreate.js, events/
// guildMemberUpdate.js, events/guildMemberRemove.js, and
// events/interactionCreate.js all call into this module rather than
// re-implementing any of this logic themselves.
//
// SQLite (services/database.js) is always the source of truth. The
// only in-memory state here is pendingOwnNicknameUpdates, a small,
// short-lived map used purely to stop this service's own
// setNickname() calls from being misread as an external nickname
// change on the very next guildMemberUpdate event - see
// markOwnNicknameUpdate()/consumeOwnNicknameUpdate() below.

const AFK_PREFIX = '[AFK] ';
const MAX_NICKNAME_LENGTH = 32;
const MAX_MESSAGE_LENGTH = 500;
const DEFAULT_MESSAGE = 'AFK';
const OWN_UPDATE_TTL_MS = 30_000;

// Nickname loop prevention
//
// Every time this service calls member.setNickname(), it records
// the exact nickname it expects to see come back through
// guildMemberUpdate. That event handler consumes the entry and
// skips reconciliation for that one update - so the AFK system's
// own writes never get reinterpreted as a staff/user nickname
// change and re-processed, which would otherwise create an
// infinite setNickname() loop between the two event handlers.

const pendingOwnNicknameUpdates = new Map(); // `${guildId}:${userId}` -> { nickname, at }

function pendingKey(guildId, userId) {
    return `${guildId}:${userId}`;
}

function markOwnNicknameUpdate(guildId, userId, nickname) {
    const now = Date.now();

    // Opportunistic cleanup: a setNickname() call that failed before
    // Discord ever emitted the matching guildMemberUpdate would
    // otherwise leave its entry here forever.
    for (const [key, entry] of pendingOwnNicknameUpdates) {
        if (now - entry.at > OWN_UPDATE_TTL_MS) {
            pendingOwnNicknameUpdates.delete(key);
        }
    }

    pendingOwnNicknameUpdates.set(pendingKey(guildId, userId), { nickname, at: now });
}

function consumeOwnNicknameUpdate(guildId, userId, actualNickname) {
    const key = pendingKey(guildId, userId);
    const entry = pendingOwnNicknameUpdates.get(key);

    if (!entry) {
        return false;
    }

    pendingOwnNicknameUpdates.delete(key);

    return entry.nickname === actualNickname;
}

// Nickname helpers

/**
 * Builds the "[AFK] <base>" nickname, truncating only the visible
 * base portion (never the value stored in the database) so the
 * result never exceeds Discord's 32-character nickname limit.
 */
function buildAfkNickname(base) {
    const trimmed = String(base ?? '').trim() || 'Unknown';
    const full = AFK_PREFIX + trimmed;

    if (full.length <= MAX_NICKNAME_LENGTH) {
        return full;
    }

    const allowed = Math.max(MAX_NICKNAME_LENGTH - AFK_PREFIX.length, 1);

    return AFK_PREFIX + trimmed.slice(0, allowed);
}

/**
 * The name the AFK prefix should be built from right now: the
 * member's current server nickname if they have one, otherwise
 * their global display name. Username is only ever used as a last
 * resort, for accounts with no global display name set at all -
 * this is never a substitute for the nickname/display name, only
 * the same fallback discord.js itself uses for User#displayName.
 */
function currentBaseName(member) {
    return member.nickname || member.user.globalName || member.user.username;
}

async function applyAfkNickname(member, base) {
    if (!member.manageable) {
        return { changed: false, error: 'not_manageable' };
    }

    const target = buildAfkNickname(base);

    if (member.nickname === target) {
        // Already correct (e.g. startup reconciliation catching up
        // with a nickname the bot already set before a restart).
        return { changed: true, error: null };
    }

    try {
        markOwnNicknameUpdate(member.guild.id, member.id, target);
        await member.setNickname(target, 'AFK enabled');
        return { changed: true, error: null };

    } catch (error) {
        log.warn(
            `AFK nickname update failed for ${member.id} in ${member.guild.id}`,
            error
        );
        return { changed: false, error: 'api_error' };
    }
}

async function restoreNickname(member, record) {
    if (!member.manageable) {
        return { changed: false, error: 'not_manageable' };
    }

    const target = record.had_nickname ? record.base_nickname : null;

    if (member.nickname === target) {
        return { changed: true, error: null };
    }

    try {
        markOwnNicknameUpdate(member.guild.id, member.id, target);
        await member.setNickname(target, 'AFK removed');
        return { changed: true, error: null };

    } catch (error) {
        log.warn(
            `AFK nickname restoration failed for ${member.id} in ${member.guild.id}`,
            error
        );
        return { changed: false, error: 'api_error' };
    }
}

// Core AFK state

function sanitizeMessage(message) {
    const trimmed = String(message ?? '').trim();
    return safe.truncate(trimmed || DEFAULT_MESSAGE, MAX_MESSAGE_LENGTH);
}

/**
 * Enable AFK for a member, or update their message if they're
 * already AFK (never creates a duplicate row - guild_id+user_id is
 * the primary key). Returns the resulting record plus nickname
 * outcome so the command can report it.
 */
async function setAfkStatus(member, rawMessage) {
    const guildId = member.guild.id;
    const userId = member.id;
    const message = sanitizeMessage(rawMessage);

    const existing = db.getAfk(guildId, userId);

    if (existing) {
        const record = db.updateAfkMessage(guildId, userId, message);
        return { record, alreadyAfk: true, nicknameError: null };
    }

    const hadNickname = member.nickname != null;
    const baseNickname = currentBaseName(member);

    const record = db.setAfk(guildId, userId, {
        message,
        startedAt: Date.now(),
        baseNickname,
        hadNickname
    });

    const nicknameResult = await applyAfkNickname(member, baseNickname);

    return { record, alreadyAfk: false, nicknameError: nicknameResult.error };
}

/**
 * Removes AFK for guildId+userId (if any), restoring the member's
 * nickname (when a live member is provided), notifying + clearing
 * watcher subscriptions. Central path used by /afk remove, the
 * automatic message-triggered removal, and nothing else - so there
 * is exactly one place this can happen incorrectly.
 */
async function clearAfk(guild, userId, { member = null } = {}) {
    const record = db.removeAfk(guild.id, userId);

    if (!record) {
        return null;
    }

    let nicknameResult = { changed: false, error: null };

    if (member) {
        nicknameResult = await restoreNickname(member, record);
    }

    await notifyWatchers(guild, userId, member);
    db.clearWatchers(guild.id, userId);

    return { record, nicknameResult };
}

// Watchers ("tell me when they are back")

async function notifyWatchers(guild, afkUserId, member) {
    const watchers = db.getWatchers(guild.id, afkUserId);

    if (!watchers.length) {
        return;
    }

    const displayName = member
        ? member.displayName
        : (await guild.client.users.fetch(afkUserId).catch(() => null))?.username || 'The user';

    for (const watcher of watchers) {
        if (watcher.watcher_user_id === afkUserId) {
            continue;
        }

        try {
            const user = await guild.client.users.fetch(watcher.watcher_user_id).catch(() => null);

            if (!user) {
                continue;
            }

            await user.send({
                embeds: [
                    embeds.info(
                        null,
                        `**${displayName}** is back online in **${guild.name}**.`
                    )
                ]
            });

        } catch (error) {
            log.warn(
                `Failed to notify AFK watcher ${watcher.watcher_user_id} for ${afkUserId} in ${guild.id}`,
                error
            );
        }
    }
}

// Mention detection

function afkComponentsFor(guildId, afkUserId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`oscar_afk:leave:${guildId}:${afkUserId}`)
            .setLabel('Leave a message')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`oscar_afk:watch:${guildId}:${afkUserId}`)
            .setLabel('Tell me when they are back')
            .setStyle(ButtonStyle.Secondary)
    );
}

async function resolveDisplayName(guild, user) {
    const member = guild.members.cache.get(user.id) || await guild.members.fetch(user.id).catch(() => null);
    return member ? member.displayName : (user.globalName || user.username);
}

/**
 * Looks at every user mentioned in a message and, for each distinct
 * AFK user among them (deduplicated - message.mentions.users is
 * already a Collection keyed by user ID, so a name mentioned twice
 * only appears once), sends a single combined notice with one embed
 * + button row per AFK user. Never sends more than one message for
 * a given incoming message, however many AFK users it mentions.
 */
async function handleMentionNotice(message) {
    const mentioned = message.mentions?.users;

    if (!mentioned || !mentioned.size) {
        return;
    }

    const guild = message.guild;
    const embedList = [];
    const rows = [];

    for (const user of mentioned.values()) {
        if (user.bot || user.id === message.author.id) {
            continue;
        }

        const record = db.getAfk(guild.id, user.id);
        const quiet = quietHours.noteFor(guild.id, user.id);

        if (!record && !quiet) {
            continue;
        }

        const displayName = await resolveDisplayName(guild, user);

        // Someone who is AFK and also in quiet hours gets one note, not two.
        const quietText = quiet ? `in quiet hours until ${quietHours.stamp(quiet.endsAt)}` : null;

        if (!record) {
            embedList.push(
                embeds.card({
                    description: `**${displayName}** is ${quietText}.`,
                    color: embeds.COLORS.info,
                })
            );
            continue;
        }

        const startedSeconds = Math.floor(record.started_at / 1000);

        embedList.push(
            embeds.card({
                description: `**${displayName}** is AFK: ${record.message} • <t:${startedSeconds}:R>` +
                    (quietText ? `\nAlso ${quietText}.` : ''),
                color: embeds.COLORS.info,
            })
        );

        // Discord allows at most 5 action rows per message; cap
        // buttons there while still showing every AFK user's embed.
        if (rows.length < 5) {
            rows.push(afkComponentsFor(guild.id, user.id));
        }
    }

    if (!embedList.length) {
        return;
    }

    try {
        await message.channel.send({
            embeds: embedList.slice(0, 10),
            components: rows,
            allowedMentions: { parse: [] }
        });

    } catch (error) {
        log.warn('Failed to send AFK mention notice', error);
    }
}

// Messagecreate integration

/**
 * Called for every real guild message (bot/DM/webhook already
 * filtered out by events/messageCreate.js). Auto-clears the
 * sender's own AFK state first, then independently checks for
 * mentions of other AFK users - removing the sender's AFK never
 * suppresses mention processing for someone else mentioned in the
 * same message (e.g. an AFK user's first message back that also
 * @-mentions another AFK user).
 */
async function handleMessage(message) {
    const guild = message.guild;

    if (!guild) {
        return;
    }

    if (db.isAfk(guild.id, message.author.id)) {
        const member = message.member || guild.members.cache.get(message.author.id);
        const result = await clearAfk(guild, message.author.id, { member });

        if (result) {
            await message.channel.send({
                content: `Welcome back, ${message.author}! Your AFK status has been removed.`,
                allowedMentions: { parse: [] }
            }).catch(() => {});
        }
    }

    await handleMentionNotice(message);
}

// Guildmemberupdate integration

/**
 * Keeps the AFK nickname prefix synchronized with genuine external
 * nickname changes (staff /nick, the member editing their own
 * nickname, etc.) made while the member is AFK. Ignores updates
 * that are this service's own setNickname() calls reflecting back
 * (see consumeOwnNicknameUpdate()), so this can never loop.
 */
async function handleNicknameSync(oldMember, newMember) {
    const guildId = newMember.guild.id;
    const userId = newMember.id;

    const record = db.getAfk(guildId, userId);

    if (!record) {
        return;
    }

    if (consumeOwnNicknameUpdate(guildId, userId, newMember.nickname)) {
        return;
    }

    if (oldMember.nickname === newMember.nickname) {
        return;
    }

    const expected = buildAfkNickname(record.base_nickname);

    if (newMember.nickname === expected) {
        return;
    }

    // A real external change: adopt it as the new base to restore to
    // once AFK ends, then keep the "[AFK] " prefix on top of it.
    const newBase = newMember.nickname != null
        ? newMember.nickname
        : (newMember.user.globalName || newMember.user.username);
    const newHadNickname = newMember.nickname != null;

    db.updateAfkBase(guildId, userId, newBase, newHadNickname);

    await applyAfkNickname(newMember, newBase);
}

// Guildmemberremove integration

/**
 * Cleans up when a member leaves: their own AFK record (and its
 * watchers) plus any watcher subscriptions they held on someone
 * else's AFK session - so a return-notification is never attempted
 * for a watcher who can no longer receive it.
 */
function handleMemberLeave(member) {
    try {
        const guildId = member.guild.id;
        const userId = member.id;

        if (db.getAfk(guildId, userId)) {
            db.removeAfk(guildId, userId);
            db.clearWatchers(guildId, userId);
        }

        db.clearWatcherSubscriptionsFor(guildId, userId);

    } catch (error) {
        log.error(
            `AFK cleanup failed for departing member ${member?.id}`,
            error
        );
    }
}

// Startup reconciliation

/**
 * On clientReady, repairs any drift between persisted AFK state and
 * the member's actual nickname (e.g. a nickname changed while the
 * bot was offline, or the very first setNickname() attempt failed).
 * Never mass-edits every member - only guilds/records already
 * persisted as AFK. Stale records for members who left are cleaned
 * up; nothing is sent publicly and watchers are never notified
 * merely because the bot restarted.
 */
async function reconcileGuild(guild) {
    const records = db.getAfkUsers(guild.id);

    for (const record of records) {
        try {
            const member = guild.members.cache.get(record.user_id)
                || await guild.members.fetch(record.user_id).catch(() => null);

            if (!member) {
                db.removeAfk(guild.id, record.user_id);
                db.clearWatchers(guild.id, record.user_id);
                continue;
            }

            const expected = buildAfkNickname(record.base_nickname);

            if (member.nickname !== expected) {
                await applyAfkNickname(member, record.base_nickname);
            }

        } catch (error) {
            log.error(
                `AFK reconciliation failed for ${record.user_id} in ${guild.id}`,
                error
            );
        }
    }
}

// Interactioncreate integration (buttons + modal)

async function handleLeaveMessageButton(interaction, guildId, afkUserId) {
    const record = db.getAfk(guildId, afkUserId);

    if (!record) {
        return interaction.reply({
            content: 'That user is no longer AFK.',
            flags: MessageFlags.Ephemeral
        });
    }

    const member = interaction.guild.members.cache.get(afkUserId);
    const label = member ? member.displayName : 'them';

    const modal = new ModalBuilder()
        .setCustomId(`oscar_afk:modal:leave:${guildId}:${afkUserId}`)
        .setTitle(safe.truncate(`Leave a message for ${label}`, 45));

    const input = new TextInputBuilder()
        .setCustomId('message')
        .setLabel('Message')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(input));

    return interaction.showModal(modal);
}

async function handleWatchButton(interaction, guildId, afkUserId) {
    if (interaction.user.id === afkUserId) {
        return interaction.reply({
            content: "You can't watch your own AFK status.",
            flags: MessageFlags.Ephemeral
        });
    }

    const record = db.getAfk(guildId, afkUserId);

    if (!record) {
        return interaction.reply({
            content: 'That user is no longer AFK.',
            flags: MessageFlags.Ephemeral
        });
    }

    if (db.isWatching(guildId, afkUserId, interaction.user.id)) {
        return interaction.reply({
            content: "You're already subscribed to their return notification.",
            flags: MessageFlags.Ephemeral
        });
    }

    db.addWatcher(guildId, afkUserId, interaction.user.id);

    return interaction.reply({
        content: "You'll be notified when they're back.",
        flags: MessageFlags.Ephemeral
    });
}

/**
 * Routes a button click on either AFK component. Custom IDs are
 * validated against the interaction's own guild (never trusted
 * blindly) and the target's live AFK state is always re-checked
 * before acting, rather than trusting the button's presence.
 */
async function handleButtonInteraction(interaction) {
    const [, action, guildId, afkUserId] = interaction.customId.split(':');

    if (!interaction.inGuild() || interaction.guildId !== guildId || !afkUserId) {
        return interaction.reply({
            content: 'This action is not valid here.',
            flags: MessageFlags.Ephemeral
        });
    }

    if (action === 'leave') {
        return handleLeaveMessageButton(interaction, guildId, afkUserId);
    }

    if (action === 'watch') {
        return handleWatchButton(interaction, guildId, afkUserId);
    }

    return interaction.reply({
        content: 'Unknown AFK action.',
        flags: MessageFlags.Ephemeral
    });
}

/**
 * Handles the "Leave a message" modal submission: validates the
 * target is still AFK, attempts a DM, and always gives the sender a
 * clear ephemeral confirmation either way. No private AFK-message
 * content is ever logged.
 */
async function handleModalInteraction(interaction) {
    const [, , , guildId, afkUserId] = interaction.customId.split(':');

    if (!interaction.inGuild() || interaction.guildId !== guildId || !afkUserId) {
        return interaction.reply({
            content: 'This action is not valid here.',
            flags: MessageFlags.Ephemeral
        });
    }

    const record = db.getAfk(guildId, afkUserId);

    if (!record) {
        return interaction.reply({
            content: 'That user is no longer AFK.',
            flags: MessageFlags.Ephemeral
        });
    }

    const text = interaction.fields.getTextInputValue('message')?.trim();

    if (!text) {
        return interaction.reply({
            content: 'Your message cannot be empty.',
            flags: MessageFlags.Ephemeral
        });
    }

    const targetUser = await interaction.client.users.fetch(afkUserId).catch(() => null);
    let delivered = false;

    if (targetUser) {
        try {
            await targetUser.send({
                embeds: [
                    embeds.info(
                        'New message',
                        `${interaction.user} left you a message in **${interaction.guild.name}** while you were AFK:\n\n${safe.truncate(text, 1000)}`
                    )
                ]
            });
            delivered = true;

        } catch (error) {
            log.warn(
                `Failed to DM AFK message to ${afkUserId} in ${guildId}`,
                error
            );
        }
    }

    return interaction.reply({
        content: delivered
            ? 'Your message has been sent.'
            : "I couldn't DM them directly (their DMs may be closed), but your message was noted.",
        flags: MessageFlags.Ephemeral
    });
}

module.exports = {
    setAfkStatus,
    clearAfk,
    handleMessage,
    handleNicknameSync,
    handleMemberLeave,
    reconcileGuild,
    handleButtonInteraction,
    handleModalInteraction,
    // Exported for focused unit testing (pure functions, no DB/Discord
    // dependency) - not intended for use outside this service/tests.
    buildAfkNickname,
    currentBaseName
};
