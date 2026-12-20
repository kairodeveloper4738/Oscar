'use strict';

// WELCOME / GOODBYE SERVICE
//
// Welcome and goodbye are two independent features. Each one has
// its own channel, message text and on/off switch, all stored per
// server (guild_config). Nothing here depends on the module system:
// once a channel is set, the message is live.
//
// The server name always comes from the Discord server itself unless
// an admin overrides it with /safety servername.
//
// Both cards are one container: heading and a few sentences beside the
// member's avatar, then the details in short groups. The sentences are
// long on purpose, because the card is as wide as its longest line.
//
//   welcome  who joined, account age, who invited them and with which
//            code, and whether they have been here before
//   goodbye  who left, how long they stayed, whether they left on
//            their own or were kicked or banned (by whom and why),
//            who invited them, their roles and their record
//
// The join and leave history behind this lives in services/departures.js
// and the invite lookups in services/inviteTracker.js.

const {
    ContainerBuilder,
    SectionBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    ThumbnailBuilder,
    MessageFlags,
    escapeMarkdown
} = require('discord.js');

const db = require('./database');
const departures = require('./departures');
const invites = require('./invites');
const log = require('../utils/logger');
const { serverName } = require('../safety/src/utils/branding');
const designs = require('./messageDesigns');
const cardRows = require('./cardRows');

const DEFAULT_WELCOME_MESSAGE = 'Welcome {user} to **{server}**!';
const DEFAULT_GOODBYE_MESSAGE = '**{username}** has left **{server}**.';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NEW_ACCOUNT_MS = 7 * DAY;
const MAX_ROLES_SHOWN = 10;
const MAX_REASON = 400;

const unix = ms => Math.floor(ms / 1000);

// Small formatting helpers

const date = ms => `<t:${unix(ms)}:D>`;
const stamp = ms => `<t:${unix(ms)}:f>`;
const ago = ms => `<t:${unix(ms)}:R>`;

function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * A length of time in words, the two biggest units only:
 * "7 days 3 hours", "4 months 2 days", "12 minutes".
 */
function span(ms) {
    const units = [
        ['year', 365 * DAY],
        ['month', 30 * DAY],
        ['day', DAY],
        ['hour', HOUR],
        ['minute', MINUTE]
    ];

    let left = Math.max(0, ms);
    const parts = [];

    for (const [name, size] of units) {
        const n = Math.floor(left / size);

        if (n > 0) {
            parts.push(plural(n, name));
            left -= n * size;
        }

        if (parts.length === 2) {
            break;
        }
    }

    return parts.length ? parts.join(' ') : 'less than a minute';
}

// One line of a details block: bold label, then the value.
function row(label, value) {
    return `**${label}** ${value}`;
}

// A line on the card that the server can hide or rename. Hidden lines come back as null.
function lineFor(design, kind) {
    const line = (key, value, suffix = '') => (cardRows.isOn(design, key) ? row(`${cardRows.labelOf(design, kind, key)}${suffix}`, value) : null);
    line.on = key => cardRows.isOn(design, key);
    return line;
}

function usernameOf(member) {
    return member.user?.username ?? member.username ?? 'Unknown User';
}

function clip(text, max) {
    const clean = String(text).replace(/\s+/g, ' ').trim();

    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * Placeholders: {user} mention, {username}, {server}.
 * Leave messages also get {duration} (time in the server), {reason}
 * and {moderator} when they are known.
 */
function interpolate(template, member, extra = {}) {
    let text = String(template)
        .replaceAll('{user}', `${member}`)
        .replaceAll('{username}', escapeMarkdown(usernameOf(member)))
        .replaceAll('{server}', serverName(member.guild));

    for (const key of ['duration', 'reason', 'moderator']) {
        if (extra[key] !== undefined) {
            text = text.replaceAll(`{${key}}`, extra[key]);
        }
    }

    return text;
}

// Channel

function resolveChannel(guild, channelId, label) {
    if (!channelId) {
        return null;
    }

    const channel = guild.channels.cache.get(channelId);

    if (!channel?.isTextBased()) {
        return null;
    }

    const perms = channel.permissionsFor(guild.members.me);

    if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
        log.warn(
            `Missing View Channel/Send Messages/Embed Links permission in ${label} channel ${channel.id} (${guild.name})`
        );

        return null;
    }

    return channel;
}

// CARDS
//
// One card per message: heading and text next to the avatar, then the
// details in groups with a divider between them. No footer, no ping.

const divider = () =>
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

function buildCard({ title, text, groups, avatarUrl, accent }) {
    const intro = new TextDisplayBuilder().setContent(`## ${title}\n${text}`);
    const card = new ContainerBuilder();

    if (accent) {
        card.setAccentColor(parseInt(String(accent).replace('#', ''), 16));
    }

    if (avatarUrl) {
        card.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(intro)
                .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl))
        );
    } else {
        card.addTextDisplayComponents(intro);
    }

    for (const group of groups) {
        const lines = group.filter(Boolean);

        if (!lines.length) {
            continue;
        }

        card
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
    }

    return card;
}

// Invite wording

/**
 * The invite sentence shown under the welcome text, or null when
 * the inviter is not known (then the line is simply left out).
 *
 * invite: { inviterId, invites, vanity } from inviteTracker.trackJoin()
 */
function inviteLine(invite) {
    if (!invite) {
        return null;
    }

    if (invite.vanity) {
        return 'You joined through the server\'s custom invite link.';
    }

    if (!invite.inviterId) {
        return null;
    }

    const count = invite.invites ?? 1;

    return `You have been invited by <@${invite.inviterId}> and it's their ${count} invite${count === 1 ? '' : 's'}.`;
}

function inviteRows(invite, line) {
    if (!invite) {
        return [];
    }

    if (invite.vanity) {
        return [line('joinedThrough', 'The server\'s custom invite link')];
    }

    if (!invite.inviterId) {
        return [];
    }

    const lines = [line('invitedBy', `<@${invite.inviterId}> · \`${invite.inviterId}\``)];

    if (invite.code) {
        const uses = invite.uses ? ` · used ${plural(invite.uses, 'time')}` : '';

        lines.push(line('inviteCode', `\`${invite.code}\`${uses}`));
    }

    return lines;
}

// WELCOME

function labelOfPrevious(entry) {
    return departures.labelFor(entry).toLowerCase();
}

/**
 * info.invite   who invited this member (from inviteTracker.trackJoin)
 * info.addedBy  id of the person who added this bot (from
 *               inviteTracker.findBotAdder)
 * info.previous earlier departures of this member, newest first
 *
 * With none of these, the card is the plain welcome.
 */
function buildWelcomeCard(member, cfg = {}, info = {}) {
    const design = info.design ?? designs.DEFAULTS.welcome;
    const line = lineFor(design, 'welcome');
    const isBot = Boolean(member.user?.bot);
    const previous = info.previous ?? [];
    const sentences = [interpolate(cfg.welcome_message || DEFAULT_WELCOME_MESSAGE, member)];

    const extra = info.addedBy
        ? `This bot was added by <@${info.addedBy}>.`
        : inviteLine(info.invite);

    if (extra && line.on('inviteSentence')) {
        sentences.push(extra);
    }

    if (previous.length && !isBot && line.on('returnSentence')) {
        sentences.push(`Welcome back, you were last here ${ago(previous[0].left_at)}.`);
    }

    const created = member.user.createdTimestamp;
    const identity = [
        line('member', `${member} · \`${member.id}\``),
        line('created', `${date(created)} · ${ago(created)}`),
        line('joined', `${stamp(Date.now())} · ${ago(Date.now())}`)
    ];

    if (isBot) {
        identity.push(line('bot',
            info.addedBy ? `Added by <@${info.addedBy}> · \`${info.addedBy}\`` : 'Automated account'
        ));
    } else if (Date.now() - created < NEW_ACCOUNT_MS) {
        identity.push(line('newAccount', `Only ${span(Date.now() - created)} old`));
    }

    const history = [];

    if (previous.length && !isBot) {
        const total = Math.max(previous.length, info.previousCount ?? 0);

        history.push(line('returning',
            `Left ${plural(total, 'time')} before · last time they were ${labelOfPrevious(previous[0])}`
        ));
    }

    return buildCard({
        title: interpolate(design.cardTitle || `Welcome to ${serverName(member.guild)}`, member),
        text: sentences.join(' '),
        avatarUrl: design.showAvatar === false ? null : member.user.displayAvatarURL({ size: 256 }),
        accent: design.cardColor || null,
        groups: [identity, history, isBot ? [] : inviteRows(info.invite, line)]
    });
}

// GOODBYE

const HEADLINES = {
    kick: '**{username}** was kicked from **{server}**.',
    ban: '**{username}** was banned from **{server}**.',
    tempban: '**{username}** was temporarily banned from **{server}**.',
    softban: '**{username}** was softbanned from **{server}**.'
};

function headlineKey(departure) {
    if (departure.action === 'TEMPBAN') return 'tempban';
    if (departure.action === 'SOFTBAN') return 'softban';

    return departure.kind;
}

function moderatorText(departure) {
    if (departure.automatic) {
        return 'Oscar protection (automatic)';
    }

    return departure.moderatorId ? `<@${departure.moderatorId}>` : null;
}

/**
 * info.departure  { kind, action, moderatorId, automatic, reason, caseId, banMs, leftAt }
 * info.join       the member's join record (source, inviter_id, code, joined_at)
 * info.inviter    { joins, active } for whoever invited them
 * info.previous   their earlier departures, newest first
 * info.roleIds    their roles, highest first
 * info.record     { warnings, cases }
 * info.activity   { level, messages }
 */
function buildGoodbyeCard(member, cfg = {}, info = {}) {
    const design = info.design ?? designs.DEFAULTS.goodbye;
    const line = lineFor(design, 'goodbye');
    const departure = info.departure ?? { kind: 'left' };
    const join = info.join ?? null;
    const previous = info.previous ?? [];
    const roleIds = info.roleIds ?? [];
    const leftAt = departure.leftAt ?? Date.now();
    const joinedAt = member.joinedTimestamp || join?.joined_at || null;
    const removed = departure.kind === 'kick' || departure.kind === 'ban';
    const mod = moderatorText(departure);

    const stayed = joinedAt && joinedAt < leftAt ? leftAt - joinedAt : null;

    // Text: the headline, how long they stayed, how they came in and
    // who removed them.
    const extra = {
        duration: stayed ? span(stayed) : 'an unknown time',
        reason: departure.reason ? clip(departure.reason, 120) : 'no reason given',
        moderator: mod ?? 'unknown'
    };

    const headline = cfg.goodbye_message
        ? interpolate(cfg.goodbye_message, member, extra)
        : interpolate(HEADLINES[headlineKey(departure)] ?? DEFAULT_GOODBYE_MESSAGE, member);

    const sentences = [headline];

    if (stayed && line.on('stayedSentence')) {
        sentences.push(`They were a member for ${span(stayed)}.`);
    }

    if (line.on('joinedViaSentence') && join?.source === 'invite' && join.inviter_id) {
        sentences.push(`They originally joined through <@${join.inviter_id}>'s invite.`);
    } else if (line.on('joinedViaSentence') && join?.source === 'vanity') {
        sentences.push('They originally joined through the server\'s custom invite link.');
    }

    if (removed && line.on('removedSentence')) {
        const verb = departure.kind === 'kick' ? 'kicked' : 'banned';

        sentences.push(mod ? `They were ${verb} by ${mod}.` : `They were ${verb}.`);
    }

    // Who and when
    const created = member.user?.createdTimestamp;
    const identity = [line('member', `${escapeMarkdown(usernameOf(member))} · \`${member.id}\``)];

    const nickname = member.nickname;

    if (nickname && nickname !== usernameOf(member)) {
        identity.push(line('nickname', escapeMarkdown(nickname)));
    }

    if (created) {
        identity.push(line('created', `${date(created)} · ${ago(created)}`));
    }

    if (joinedAt) {
        identity.push(line('joined', `${stamp(joinedAt)} · ${ago(joinedAt)}`));
    }

    identity.push(line('left', `${stamp(leftAt)} · ${ago(leftAt)}`));

    if (stayed) {
        identity.push(line('timeIn', span(stayed)));
    }

    if (previous.length) {
        identity.push(line('returning',
            `Had left ${plural(previous.length, 'time')} before · last time ${labelOfPrevious(previous[0])} ${ago(previous[0].left_at)}`
        ));
    }

    // How they left
    const how = [];
    let label = departures.labelFor(departure);

    if (departure.kind === 'unknown') {
        label += ' · Oscar needs View Audit Log to tell the difference';
    } else if (departure.banMs) {
        label += ` for ${span(departure.banMs)}`;
    }

    how.push(line('departure', label));

    if (removed) {
        how.push(line('moderator', mod ?? 'Not shown in the audit log'));

        if (departure.caseId) {
            how.push(line('case', `#${departure.caseId}`));
        }

        how.push(line('reason',
            departure.reason ? escapeMarkdown(clip(departure.reason, MAX_REASON)) : 'No reason provided'
        ));
    }

    // How they came in
    const entry = [];

    if (join?.source === 'invite' && join.inviter_id) {
        entry.push(line('invitedBy', `<@${join.inviter_id}> · \`${join.inviter_id}\``));

        if (join.code) {
            entry.push(line('inviteCode', `\`${join.code}\``));
        }

        if (info.inviter) {
            entry.push(line('theirInvites',
                `${info.inviter.joins} joined · ${info.inviter.active} still here`
            ));
        }
    } else if (join?.source === 'vanity') {
        entry.push(line('joinedThrough', 'The server\'s custom invite link'));
    } else {
        entry.push(line('invitedBy', 'Not recorded'));
    }

    // Roles and record
    const rolesBlock = [];

    if (roleIds.length) {
        const shown = roleIds.slice(0, MAX_ROLES_SHOWN).map(id => `<@&${id}>`).join(' ');
        const more = roleIds.length > MAX_ROLES_SHOWN ? ` +${roleIds.length - MAX_ROLES_SHOWN} more` : '';

        rolesBlock.push(line('roles', `${shown}${more}`, ` (${roleIds.length})`));
        rolesBlock.push(line('highestRole', `<@&${roleIds[0]}>`));
    }

    if (info.activity && (info.activity.level > 0 || info.activity.messages > 0)) {
        rolesBlock.push(line('activity',
            `Level ${info.activity.level} · ${info.activity.messages.toLocaleString('en-US')} messages`
        ));
    }

    if (info.record && (info.record.warnings > 0 || info.record.cases > 0)) {
        rolesBlock.push(line('record',
            `${plural(info.record.warnings, 'active warning')} · ${plural(info.record.cases, 'case')}`
        ));
    }

    return buildCard({
        title: interpolate(design.cardTitle || `Goodbye from ${serverName(member.guild)}`, member, extra),
        text: sentences.join(' '),
        avatarUrl: design.showAvatar === false ? null : member.user?.displayAvatarURL?.({ size: 256 }),
        accent: design.cardColor || null,
        groups: [identity, how, entry, rolesBlock]
    });
}

// Gathering what the cards show

function roleIdsOf(member) {
    const cache = member.roles?.cache;

    if (!cache?.values) {
        return [];
    }

    return [...cache.values()]
        .filter(role => role.id !== member.guild.id)
        .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
        .map(role => role.id);
}

// The join record, falling back to the older invite_joins table for
// members who joined before joins were recorded.
function joinRecord(guildId, userId) {
    const stored = departures.joinOf(guildId, userId);

    if (stored) {
        return stored;
    }

    const older = invites.inviterOf(guildId, userId);

    return older
        ? { source: 'invite', inviter_id: older.inviter_id, code: older.code, joined_at: older.joined_at }
        : null;
}

/**
 * Everything the leave card shows, collected from the database and
 * from the member object. Call it BEFORE recording this departure,
 * so "returning member" only counts earlier ones.
 */
function gatherLeaveInfo(member, departure = { kind: 'left' }) {
    const guildId = member.guild.id;
    const join = joinRecord(guildId, member.id);
    const xp = db.xp(guildId, member.id);

    return {
        departure,
        join,
        inviter: join?.inviter_id ? invites.stats(guildId, join.inviter_id) : null,
        previous: departures.previousDepartures(guildId, member.id, 5),
        roleIds: roleIdsOf(member),
        record: {
            warnings: db.warnings(guildId, member.id).length,
            cases: db.cases(guildId, member.id, 100).length
        },
        activity: { level: xp.level ?? 0, messages: xp.messages ?? 0 }
    };
}

/**
 * A made-up departure for /goodbye preview, so a server can see how
 * a kick or a ban will look without anyone being removed.
 */
function previewLeaveInfo(member, kind = 'left', moderatorId = null) {
    const info = gatherLeaveInfo(member, { kind: 'left' });

    if (kind === 'kick' || kind === 'ban') {
        info.departure = {
            kind,
            moderatorId,
            automatic: false,
            reason: 'Example reason shown in the preview',
            caseId: null,
            banMs: 0
        };
    }

    return info;
}

// Sending

async function deliver(member, { enabledKey, channelKey, label, build, kind, extra = () => ({}) }) {
    const cfg = db.guild(member.guild.id);

    if (!cfg[enabledKey] || !cfg[channelKey]) {
        return false;
    }

    const channel = resolveChannel(member.guild, cfg[channelKey], label);

    if (!channel) {
        return false;
    }

    try {
        // A server that designed its own message gets that. Otherwise the card is the whole message.
        const design = designs.get(member.guild.id, kind);
        const custom = design.style !== 'card'
            ? designs.render(design, designs.contextFor(member, member.guild, extra(member)))
            : null;

        const sent = await channel.send(custom ?? {
            components: [build(member, cfg, design)],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] }
        });

        designs.scheduleDelete(sent, design);
        return true;

    } catch (error) {
        log.error(`Failed to send ${label} message in ${member.guild.name}`, error);
        return false;
    }
}

/** What {duration}, {reason} and {moderator} mean in a goodbye message. */
function leaveExtra(member, info) {
    const departure = info?.departure ?? { kind: 'left' };
    const leftAt = departure.leftAt ?? Date.now();
    const joinedAt = member.joinedTimestamp || info?.join?.joined_at || null;
    const mod = moderatorText(departure);

    return {
        duration: joinedAt && joinedAt < leftAt ? span(leftAt - joinedAt) : 'an unknown time',
        reason: departure.reason ? clip(departure.reason, 120) : 'no reason given',
        moderator: mod ?? 'unknown'
    };
}

/** A private welcome message, for servers that turned it on in the welcome design. */
async function sendWelcomeDm(member) {
    if (member.user?.bot) return false;

    const cfg = db.guild(member.guild.id);
    if (!cfg.welcome_enabled) return false;

    const design = designs.get(member.guild.id, 'welcome');
    if (!design.dm) return false;

    const payload = designs.render(design, designs.contextFor(member, member.guild), { force: true });
    await member.send(payload).catch(() => {});
    return true;
}

/**
 * info.invite / info.addedBy: see buildWelcomeCard(). Earlier
 * departures are looked up here unless info.previous is given.
 */
function sendJoinMessage(member, info = {}) {
    return deliver(member, {
        enabledKey: 'welcome_enabled',
        channelKey: 'welcome_channel_id',
        label: 'welcome',
        kind: 'welcome',
        build: (target, cfg, design) => {
            const previous = info.previous ?? departures.previousDepartures(target.guild.id, target.id, 5);

            return buildWelcomeCard(target, cfg, {
                ...info,
                design,
                previous,
                previousCount: previous.length ? departures.departureCount(target.guild.id, target.id) : 0
            });
        }
    });
}

/**
 * info: what gatherLeaveInfo() returns. Without it, the card is built
 * from the database as a plain leave.
 */
function sendLeaveMessage(member, info) {
    return deliver(member, {
        enabledKey: 'goodbye_enabled',
        channelKey: 'goodbye_channel_id',
        label: 'goodbye',
        kind: 'goodbye',
        extra: target => leaveExtra(target, info ?? gatherLeaveInfo(target)),
        build: (target, cfg, design) => buildGoodbyeCard(target, cfg, { ...(info ?? gatherLeaveInfo(target)), design })
    });
}

// WHAT THE EVENTS CALL

/**
 * Someone joined: remember how they got in, then welcome them.
 * Never throws; each step is separate so one failing never stops
 * the other.
 */
async function handleJoin(member, info = {}) {
    try {
        departures.recordJoin(member.guild.id, member.id, {
            joinedAt: Date.now(),
            ...departures.describeJoin(member, info)
        });
    } catch (error) {
        log.warn('Could not record a join', { error: error.message });
    }

    sendWelcomeDm(member).catch(error => log.warn('Could not send the welcome DM', { error: error.message }));

    return sendJoinMessage(member, info);
}

/**
 * Someone left: work out how, write it down, then post the card.
 * The history is read before the new row is written, so "returning
 * member" only counts earlier departures. `options` is passed to the
 * audit log lookup (attempts / retryMs, for tests).
 */
async function handleLeave(member, options = {}) {
    const guildId = member.guild.id;

    let departure = { kind: 'left' };

    try {
        departure = await departures.resolveDeparture(member, options);
    } catch (error) {
        log.warn('Could not work out how a member left', { error: error.message });
    }

    departure.leftAt = Date.now();

    let info = null;

    try {
        info = gatherLeaveInfo(member, departure);

        departures.record({
            guildId,
            userId: member.id,
            username: usernameOf(member),
            leftAt: departure.leftAt,
            joinedAt: member.joinedTimestamp || info.join?.joined_at || null,
            kind: departure.kind,
            action: departure.action,
            moderatorId: departure.moderatorId,
            reason: departure.reason,
            caseId: departure.caseId,
            banMs: departure.banMs,
            inviterId: info.join?.inviter_id ?? null,
            code: info.join?.code ?? null,
            source: info.join?.source ?? null,
            roleIds: info.roleIds
        });
    } catch (error) {
        log.warn('Could not record a departure', { error: error.message });
    }

    // One exit survey DM to members who left on their own. It never delays or breaks the leave card.
    require('./feedbackUI').sendExitSurvey(member, departure).catch(error => {
        log.warn('Could not send the exit survey', { error: error.message });
    });

    return sendLeaveMessage(member, info ?? undefined);
}

module.exports = {
    interpolate,
    resolveChannel,
    buildWelcomeCard,
    buildGoodbyeCard,
    gatherLeaveInfo,
    previewLeaveInfo,
    span,
    DEFAULT_WELCOME_MESSAGE,
    DEFAULT_GOODBYE_MESSAGE,
    sendJoinMessage,
    sendLeaveMessage,
    sendWelcomeDm,
    handleJoin,
    handleLeave
};
