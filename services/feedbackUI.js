'use strict';

// Everything a person sees in the feedback system: the welcome DM, the rating
// flow, check-ins, the exit survey, the staff inbox and the settings screen.
// Every control has a custom ID that starts with "oscar_fb:", so it keeps working
// after a restart and inside a DM, where there is no server to read from.
//
// The IDs carry what the next step needs, for example oscar_fb:t:<server>:<rating>.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    ChannelSelectMenuBuilder, RoleSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
    ChannelType, PermissionFlagsBits, MessageFlags
} = require('discord.js');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');
const { e } = require('../safety/src/utils/emojis');
const feedback = require('./feedback');
const memberPrefs = require('./memberPrefs');

const PREFIX = 'oscar_fb:';
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });
const none = { parse: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const show = (interaction, payload) =>
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.())
        ? interaction.update(payload)
        : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });

const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`${PREFIX}${id}`).setLabel(label).setStyle(style);
const row = (...parts) => new ActionRowBuilder().addComponents(...parts);

const stars = n => `${e('star').repeat(n)} ${n} out of 5`.trim();
const ratingRow = (prefix, guildId) => row(...[1, 2, 3, 4, 5].map(n => button(`${prefix}:${guildId}:${n}`, String(n))));

const guildOf = (interaction, guildId) => interaction.client.guilds.cache.get(guildId) ?? null;

// Screens

function welcomeDm(guild) {
    return {
        embeds: [embeds.card({
            title: `Welcome to ${guild.name}`,
            description: 'Thanks for joining. If you ever want to tell the server how it is going, you can do it here, whenever you like. It only takes a moment.'
        })],
        components: [row(button(`go:${guild.id}`, 'Share feedback', ButtonStyle.Primary), button(`ask:${guild.id}`, 'Ask me now and then'))]
    };
}

const ratingScreen = guild => ({
    embeds: [embeds.card({ title: 'How is it going?', description: `Choose a number from 1 to 5 for ${guild.name}, where 5 is great.` })],
    components: [ratingRow('r', guild.id)]
});

const topicScreen = (guild, rating) => ({
    embeds: [embeds.card({ title: 'What is it about?', description: `You chose ${stars(rating)}. Pick the closest topic.` })],
    components: [row(
        new StringSelectMenuBuilder().setCustomId(`${PREFIX}t:${guild.id}:${rating}`).setPlaceholder('Choose a topic')
            .addOptions(feedback.TOPICS.map(t => new StringSelectMenuOptionBuilder().setLabel(t.label).setValue(t.id)))
    )]
});

function finalScreen(guild, rating, topic, anon) {
    const tail = `${guild.id}:${rating}:${topic}:${anon ? 1 : 0}`;
    return {
        embeds: [embeds.card({
            title: 'Ready to send',
            description: `**Rating:** ${stars(rating)}\n**Topic:** ${feedback.labelOf(feedback.TOPICS, topic)}\n**Sent:** ${anon ? 'Anonymously. Staff will not see your name.' : 'With your name.'}\n\nYou can add a few words first, or send it as it is.`
        })],
        components: [row(
            button(`a:${tail.replace(/:[01]$/, `:${anon ? 0 : 1}`)}`, anon ? 'Use my name instead' : 'Send anonymously'),
            button(`c:${tail}`, 'Add a comment'),
            button(`s:${tail}`, 'Send', ButtonStyle.Success)
        )]
    };
}

const thanks = (note = null) => ({
    embeds: [embeds.card({ title: 'Thank you', description: `Your feedback was sent to the staff.${note ? `\n\n${note}` : ''}\n\nYou can delete everything you have sent in \`/me\`, under My data.` })],
    components: []
});

function checkinDm(guild) {
    return {
        embeds: [embeds.card({
            title: `A quick question about ${guild.name}`,
            description: 'How is the server going for you? Choose 1 to 5, where 5 is great. Your rating is sent without your name.'
        })],
        components: [ratingRow('cr', guild.id), row(button(`no:${guild.id}`, 'Do not ask me again'))]
    };
}

function exitDm(guild) {
    return {
        embeds: [embeds.card({
            title: `Thanks for being part of ${guild.name}`,
            description: 'One quick question, and it is anonymous. How was your time there? Choose 1 to 5, where 5 is great.'
        })],
        components: [ratingRow('xr', guild.id)]
    };
}

const reasonScreen = (guild, rating) => ({
    embeds: [embeds.card({ title: 'What was the main reason?', description: `You chose ${stars(rating)}.` })],
    components: [row(
        new StringSelectMenuBuilder().setCustomId(`${PREFIX}xs:${guild.id}:${rating}`).setPlaceholder('Choose a reason')
            .addOptions(feedback.EXIT_REASONS.map(r => new StringSelectMenuOptionBuilder().setLabel(r.label).setValue(r.id)))
    )]
});

const exitFinalScreen = (guild, rating, reason) => ({
    embeds: [embeds.card({
        title: 'Ready to send',
        description: `**Rating:** ${stars(rating)}\n**Reason:** ${feedback.labelOf(feedback.EXIT_REASONS, reason)}\n\nIf you like, tell us what would bring you back.`
    })],
    components: [row(button(`xc:${guild.id}:${rating}:${reason}`, 'What would bring me back?'), button(`xsend:${guild.id}:${rating}:${reason}`, 'Send', ButtonStyle.Success))]
});

// The staff inbox

function inboxMessage(row_, guild) {
    const kindTitle = { feedback: 'Feedback', checkin: 'Check-in', exit: 'Left the server' }[row_.kind] ?? 'Feedback';
    const from = row_.anonymous ? 'Anonymous' : `<@${row_.user_id}>`;

    const fields = [
        { name: 'Rating', value: stars(row_.rating), inline: true },
        { name: row_.kind === 'exit' ? 'Reason' : 'Topic', value: (row_.kind === 'exit' ? feedback.labelOf(feedback.EXIT_REASONS, row_.reason) : feedback.labelOf(feedback.TOPICS, row_.topic)) ?? 'Not given', inline: true },
        { name: 'From', value: from, inline: true },
        {
            name: 'Status',
            value: row_.status === 'new' ? 'New' : `${feedback.labelOf(feedback.STATUSES, row_.status)}, set by <@${row_.status_by}> <t:${Math.floor(row_.status_at / 1000)}:R>`
        }
    ];
    if (row_.comment) fields.push({ name: row_.kind === 'exit' ? 'What would bring them back' : 'Comment', value: row_.comment.slice(0, 1000) });

    const statusButtons = feedback.STATUSES.map(s =>
        button(`st:${row_.id}:${s.id}`, s.label, row_.status === s.id ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(row_.status === s.id)
    );

    return {
        embeds: [embeds.card({ title: kindTitle, fields })],
        components: [row(...statusButtons, button(`rp:${row_.id}`, 'Reply'))],
        allowedMentions: none
    };
}

async function postToInbox(client, row_) {
    const settings = feedback.settings(row_.guild_id);
    const guild = client.guilds.cache.get(row_.guild_id);
    if (!guild || !settings.inbox_channel_id) return false;

    const channel = guild.channels.cache.get(settings.inbox_channel_id);
    if (!channel?.isTextBased?.()) return false;

    const payload = inboxMessage(row_, guild);
    const ping = row_.kind === 'feedback' && settings.ping_role_id;
    const sent = await channel.send({
        ...payload,
        content: ping ? `<@&${settings.ping_role_id}>` : undefined,
        allowedMentions: ping ? { roles: [settings.ping_role_id] } : none
    });

    feedback.setInboxMessage(row_.id, channel.id, sent.id);
    return true;
}

async function refreshInbox(client, row_) {
    if (!row_.inbox_channel_id || !row_.inbox_message_id) return;
    const guild = client.guilds.cache.get(row_.guild_id);
    const channel = guild?.channels.cache.get(row_.inbox_channel_id);
    const message = await channel?.messages?.fetch(row_.inbox_message_id).catch(() => null);
    if (message) await message.edit(inboxMessage(row_, guild)).catch(() => {});
}

// Sending

async function send(client, user, payload, guildId, kind) {
    try {
        await user.send(payload);
        feedback.recordDelivery(guildId, kind, true);
        return true;
    } catch {
        // Closed DMs are normal. They are counted, never treated as an error.
        feedback.recordDelivery(guildId, kind, false);
        return false;
    }
}

/** A short DM that thanks a new member and offers to take feedback. */
async function sendWelcomeDm(member, now = Date.now()) {
    const guild = member.guild;
    const settings = feedback.settings(guild.id);

    if (!settings.enabled || !settings.welcome_dm || member.user?.bot) return false;
    if (!memberPrefs.allowsDm(guild.id, member.id, 'important')) return false;

    const state = feedback.state(guild.id, member.id);
    if (state.welcomed_at && now - state.welcomed_at < 7 * 24 * 60 * 60 * 1000) return false;

    feedback.patchState(guild.id, member.id, { welcomed_at: now });
    return send(guild.client, member.user ?? member, welcomeDm(guild), guild.id, 'welcome');
}

/** One survey DM to someone who left on their own. Never retried. */
async function sendExitSurvey(member, departure, now = Date.now()) {
    const guild = member.guild;
    const settings = feedback.settings(guild.id);

    if (!settings.enabled || !settings.exit_survey || member.user?.bot) return false;
    if (departure?.kind && departure.kind !== 'left') return false;
    if (!memberPrefs.allowsDm(guild.id, member.id, 'important')) return false;

    const state = feedback.state(guild.id, member.id);
    if (state.exit_asked_at && now - state.exit_asked_at < 24 * 60 * 60 * 1000) return false;

    feedback.patchState(guild.id, member.id, { exit_asked_at: now });
    return send(guild.client, member.user ?? member, exitDm(guild), guild.id, 'exit');
}

/** Sends the check-ins that are due. Runs a few times a day, spaced out. */
async function tickCheckins(client, { now = Date.now(), delayMs = 3000 } = {}) {
    let sent = 0;

    for (const guild of client.guilds.cache.values()) {
        const settings = feedback.settings(guild.id);
        if (!settings.enabled || !settings.checkins) continue;

        for (const userId of feedback.dueForCheckin(guild.id, guild.memberCount, { now })) {
            // Only members who chose "everything" are asked.
            if (!memberPrefs.allowsDm(guild.id, userId, 'everything')) continue;

            const member = await guild.members.fetch(userId).catch(() => null);
            if (!member) continue;

            const state = feedback.state(guild.id, userId);
            feedback.patchState(guild.id, userId, { last_asked_at: now, checkins_sent: state.checkins_sent + 1 });

            if (await send(client, member.user ?? member, checkinDm(guild), guild.id, 'checkin')) sent += 1;
            if (delayMs) await sleep(delayMs);
        }
    }

    return sent;
}

// Settings (staff)

const isStaff = interaction => interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
    || interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
const isAdmin = interaction => interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

function settingsScreen(guild, note = null) {
    const s = feedback.settings(guild.id);
    const on = value => (value ? 'On' : 'Off');

    const lines = [
        `**Feedback:** ${s.enabled ? 'On' : 'Off. Choose an inbox channel, or press Quick setup.'}`,
        `**Inbox:** ${s.inbox_channel_id ? `<#${s.inbox_channel_id}>` : 'Not set'}`,
        `**Ping role:** ${s.ping_role_id ? `<@&${s.ping_role_id}>` : 'None'}`,
        `**Welcome DM:** ${on(s.welcome_dm)}`,
        `**Check-ins:** ${on(s.checkins)}${guild.memberCount < feedback.CHECKIN_MIN_MEMBERS ? ` (waits until the server has ${feedback.CHECKIN_MIN_MEMBERS} members)` : ''}`,
        `**Exit survey:** ${on(s.exit_survey)}`,
        `**Kept for:** ${s.retention_days} days`
    ];

    const inbox = new ChannelSelectMenuBuilder().setCustomId(`${PREFIX}cfginbox`).setPlaceholder('Inbox channel')
        .addChannelTypes(ChannelType.GuildText).setMinValues(0).setMaxValues(1);
    const role = new RoleSelectMenuBuilder().setCustomId(`${PREFIX}cfgrole`).setPlaceholder('Role to ping for new feedback')
        .setMinValues(0).setMaxValues(1);

    return {
        content: note ?? undefined,
        embeds: [embeds.card({ title: 'Feedback settings', description: lines.join('\n') })],
        components: [
            row(inbox),
            row(role),
            row(
                button('cfgwelcome', `Welcome DM: ${on(s.welcome_dm).toLowerCase()}`),
                button('cfgcheck', `Check-ins: ${on(s.checkins).toLowerCase()}`),
                button('cfgexit', `Exit survey: ${on(s.exit_survey).toLowerCase()}`),
                button('cfgkeep', 'Keep for...'),
                button('cfgquick', 'Quick setup', ButtonStyle.Success).setDisabled(!!s.inbox_channel_id)
            )
        ],
        allowedMentions: none
    };
}

async function quickSetup(guild) {
    const me = guild.members.me;
    if (!me.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles])) {
        return { ok: false, text: 'I need the Manage Channels and Manage Roles permissions to create the inbox.' };
    }

    const P = PermissionFlagsBits;
    const staffRoles = guild.roles.cache.filter(r => !r.managed && r.id !== guild.id && (r.permissions.has(P.Administrator) || r.permissions.has(P.ManageGuild)));

    const channel = await guild.channels.create({
        name: 'feedback-inbox',
        type: ChannelType.GuildText,
        topic: 'Feedback from members. Staff only.',
        permissionOverwrites: [
            { id: guild.id, deny: [P.ViewChannel] },
            { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory] },
            ...staffRoles.map(r => ({ id: r.id, allow: [P.ViewChannel, P.ReadMessageHistory] }))
        ],
        reason: 'Feedback inbox'
    });

    feedback.setSetting(guild.id, 'inbox_channel_id', channel.id);
    feedback.setSetting(guild.id, 'enabled', true);
    return { ok: true, channel };
}

function summaryScreen(guild, days) {
    const s = feedback.summary(guild.id, days);

    if (!s.total) {
        return { embeds: [embeds.card({ title: `Feedback, last ${days} days`, description: 'No feedback yet in this time. It will show up here as members send it.' })] };
    }

    const list = items => (items.length ? items.map(([name, n]) => `${name} (${n})`).join(', ') : 'None yet');
    const topics = s.topics.map(([id, n]) => [feedback.labelOf(feedback.TOPICS, id) ?? id, n]);
    const reasons = s.exitReasons.map(([id, n]) => [feedback.labelOf(feedback.EXIT_REASONS, id) ?? id, n]);

    const lines = [
        `**Responses:** ${s.total}`,
        `**Average rating:** ${s.average} out of 5`,
        `**Top topics:** ${list(topics)}`,
        `**Why people left:** ${list(reasons)}`,
        `**Exit surveys:** ${s.exitDelivered} sent, ${s.exitNotDelivered} could not be delivered (closed DMs or members who cannot be reached)`
    ];

    return { embeds: [embeds.card({ title: `Feedback, last ${days} days`, description: lines.join('\n') })] };
}

// Handling

const keepForm = days => new ModalBuilder().setCustomId(`${PREFIX}cfgkeepm`).setTitle('How long to keep feedback').addComponents(
    row(new TextInputBuilder().setCustomId('days').setLabel('Days (30 to 730)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue(String(days)))
);

const commentForm = (customId, title, label) => new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(
    row(new TextInputBuilder().setCustomId('text').setLabel(label).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(feedback.MAX_COMMENT))
);

async function submit(interaction, { guild, kind, rating, topic = null, reason = null, comment = null, anonymous = false }) {
    const result = feedback.create({ guildId: guild.id, userId: interaction.user.id, kind, rating, topic, reason, comment, anonymous });

    if (!result.ok) {
        const wait = Math.ceil((result.waitMs ?? 0) / 60000);
        const text = result.reason === 'slow' ? `You sent feedback a moment ago. Please wait ${wait} minute${wait === 1 ? '' : 's'} before sending more.` : 'That rating was not valid.';
        await interaction.reply(ephemeral(text));
        return { failed: true };
    }

    const row_ = feedback.get(result.id);
    const delivered = await postToInbox(interaction.client, row_).catch(error => {
        log.warn('Could not post feedback to the inbox', { error: error.message });
        return false;
    });

    return { id: result.id, delivered };
}

async function handle(interaction) {
    const [, action, a, b, c, d] = interaction.customId.split(':');
    const client = interaction.client;

    // Staff controls on an inbox message
    if (action === 'st' || action === 'rp' || action === 'rpm') return handleStaff(interaction, action, a, b);
    if (action.startsWith('cfg') || action === 'sum') return handleSettings(interaction, action);

    // Everything else belongs to a member, in a DM or in /me
    const guild = guildOf(interaction, a ?? interaction.guildId);
    if (!guild && !['ac', 'acm'].includes(action)) return interaction.reply(ephemeral('I can no longer find that server.'));

    const needsMembership = ['go', 'r', 't', 'a', 'c', 's', 'cm'].includes(action);
    if (needsMembership) {
        if (!feedback.isEnabled(guild.id)) return interaction.reply(ephemeral('Feedback is not turned on in this server.'));
        const member = await guild.members.fetch(interaction.user.id).catch(() => null);
        if (!member) return interaction.reply(ephemeral('You are not in this server any more.'));
    }

    switch (action) {
        case 'go': return show(interaction, ratingScreen(guild));
        case 'r': return show(interaction, topicScreen(guild, Number(b)));
        case 't': return show(interaction, finalScreen(guild, Number(b), interaction.values[0], false));
        case 'a': return show(interaction, finalScreen(guild, Number(b), c, d === '1'));
        case 'c': return interaction.showModal(commentForm(`${PREFIX}cm:${a}:${b}:${c}:${d}`, 'Add a comment', 'What would you like to add?'));

        case 's':
        case 'cm': {
            const comment = action === 'cm' ? interaction.fields.getTextInputValue('text') : null;
            const sent = await submit(interaction, { guild, kind: 'feedback', rating: Number(b), topic: c, comment, anonymous: d === '1' });
            if (sent.failed) return;
            return show(interaction, thanks(sent.delivered ? null : 'The staff have not chosen an inbox yet, so they may not see it right away.'));
        }

        case 'ask':
            memberPrefs.set(guild.id, interaction.user.id, { dm_level: 'everything' });
            return show(interaction, { embeds: [embeds.card({ title: 'Saved', description: 'I may ask you for a quick rating now and then. You can change this any time in `/me`, under Notifications.' })], components: [] });

        case 'no':
            feedback.optOut(guild.id, interaction.user.id);
            return show(interaction, { embeds: [embeds.card({ title: 'Understood', description: 'I will not ask you again.' })], components: [] });

        // Check-in: one tap, anonymous, optional comment afterwards
        case 'cr': {
            const sent = await submit(interaction, { guild, kind: 'checkin', rating: Number(b), anonymous: true });
            if (sent.failed) return;
            return show(interaction, {
                embeds: [embeds.card({ title: 'Thank you', description: 'Your rating was sent without your name. Want to add a few words?' })],
                components: [row(button(`ac:${sent.id}`, 'Add a comment'))]
            });
        }
        case 'ac': {
            const entry = feedback.get(Number(a));
            if (!entry || entry.user_id !== interaction.user.id) return interaction.reply(ephemeral('That response is no longer there.'));
            return interaction.showModal(commentForm(`${PREFIX}acm:${a}`, 'Add a comment', 'What would you like to add?'));
        }
        case 'acm': {
            const entry = feedback.get(Number(a));
            if (!entry || entry.user_id !== interaction.user.id) return interaction.reply(ephemeral('That response is no longer there.'));
            const text = interaction.fields.getTextInputValue('text').trim().slice(0, feedback.MAX_COMMENT);
            db_comment(entry.id, text);
            await refreshInbox(client, feedback.get(entry.id));
            return show(interaction, { embeds: [embeds.card({ title: 'Thank you', description: 'Your comment was added.' })], components: [] });
        }

        // Exit survey
        case 'xr': return show(interaction, reasonScreen(guild, Number(b)));
        case 'xs': return show(interaction, exitFinalScreen(guild, Number(b), interaction.values[0]));
        case 'xc': return interaction.showModal(commentForm(`${PREFIX}xm:${a}:${b}:${c}`, 'What would bring you back?', 'Tell us in a few words'));
        case 'xsend':
        case 'xm': {
            const comment = action === 'xm' ? interaction.fields.getTextInputValue('text') : null;
            const sent = await submit(interaction, { guild, kind: 'exit', rating: Number(b), reason: c, comment, anonymous: true });
            if (sent.failed) return;
            return show(interaction, { embeds: [embeds.card({ title: 'Thank you', description: 'Your answer was sent without your name. We hope to see you again.' })], components: [] });
        }

        default: return interaction.reply(ephemeral('That option is no longer available.'));
    }
}

function db_comment(id, text) {
    require('./database').db.prepare('UPDATE feedback_responses SET comment=? WHERE id=?').run(text || null, id);
}

async function handleStaff(interaction, action, idText, status) {
    if (!interaction.guild || !isStaff(interaction)) return interaction.reply(ephemeral('Only staff can do that.'));

    const entry = feedback.get(Number(idText));
    if (!entry || entry.guild_id !== interaction.guild.id) return interaction.reply(ephemeral('That feedback is no longer there.'));

    if (action === 'st') {
        const updated = feedback.setStatus(entry.id, status, interaction.user.id);
        if (!updated) return interaction.reply(ephemeral('That status is not available.'));
        return interaction.update(inboxMessage(updated, interaction.guild));
    }

    if (action === 'rp') {
        return interaction.showModal(commentForm(`${PREFIX}rpm:${entry.id}`, 'Reply to the member', 'Your reply').setComponents(
            row(new TextInputBuilder().setCustomId('text').setLabel('Your reply').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000))
        ));
    }

    // rpm: the reply goes to the member by DM, so anonymous members never lose their anonymity.
    const text = interaction.fields.getTextInputValue('text').trim();
    if (!text) return interaction.reply(ephemeral('Write a reply first.'));

    const user = await interaction.client.users.fetch(entry.user_id).catch(() => null);
    const quote = entry.comment ? `\n\n**You wrote:** ${entry.comment.slice(0, 300)}` : '';

    try {
        await user.send({ embeds: [embeds.card({ title: `A reply from ${interaction.guild.name}`, description: `${text}${quote}` })] });
    } catch {
        return interaction.reply(ephemeral('I could not send that. The member has closed DMs or can no longer be reached.'));
    }

    return interaction.reply(ephemeral('Your reply was sent.'));
}

async function handleSettings(interaction, action) {
    if (!interaction.guild || !isAdmin(interaction)) return interaction.reply(ephemeral('You need the Manage Server permission to change feedback settings.'));

    const guild = interaction.guild;
    const redraw = note => show(interaction, settingsScreen(guild, note));
    const flip = key => feedback.setSetting(guild.id, key, !feedback.settings(guild.id)[key]);

    switch (action) {
        case 'cfginbox': {
            const id = interaction.values[0] ?? null;
            feedback.setSetting(guild.id, 'inbox_channel_id', id);
            feedback.setSetting(guild.id, 'enabled', !!id);
            return redraw(id ? 'Feedback is on.' : 'Feedback is off.');
        }
        case 'cfgrole':
            feedback.setSetting(guild.id, 'ping_role_id', interaction.values[0] ?? null);
            return redraw();
        case 'cfgwelcome': flip('welcome_dm'); return redraw();
        case 'cfgcheck': flip('checkins'); return redraw();
        case 'cfgexit': flip('exit_survey'); return redraw();
        case 'cfgkeep': return interaction.showModal(keepForm(feedback.settings(guild.id).retention_days));
        case 'cfgkeepm': {
            const days = Number(interaction.fields.getTextInputValue('days'));
            if (!Number.isInteger(days) || days < 30 || days > 730) return interaction.reply(ephemeral('Use a whole number of days from 30 to 730.'));
            feedback.setSetting(guild.id, 'retention_days', days);
            return redraw('Saved.');
        }
        case 'cfgquick': {
            await interaction.deferUpdate();
            try {
                const done = await quickSetup(guild);
                return interaction.editReply(settingsScreen(guild, done.ok ? `Done. Feedback goes to ${done.channel}.` : done.text));
            } catch (error) {
                log.error('Feedback quick setup failed', error);
                return interaction.editReply(settingsScreen(guild, 'I could not create the inbox. Check that I have Manage Channels and Manage Roles.'));
            }
        }
        default: return interaction.reply(ephemeral('That option is no longer available.'));
    }
}

async function openSettings(interaction) {
    if (!interaction.inGuild()) return interaction.reply(ephemeral('This only works in a server.'));
    if (!isAdmin(interaction)) return interaction.reply(ephemeral('You need the Manage Server permission to change feedback settings.'));
    return interaction.reply({ ...settingsScreen(interaction.guild), flags: MessageFlags.Ephemeral });
}

async function openSummary(interaction, days = 30) {
    if (!interaction.inGuild()) return interaction.reply(ephemeral('This only works in a server.'));
    if (!isStaff(interaction)) return interaction.reply(ephemeral('Only staff can read the feedback summary.'));
    return interaction.reply({ ...summaryScreen(interaction.guild, days), flags: MessageFlags.Ephemeral });
}

let timer = null;

function start(client) {
    if (timer) return;
    const run = () => {
        tickCheckins(client).catch(error => log.warn('Feedback check-ins failed', { error: error.message }));
        try { feedback.cleanup(); } catch { /* the next run tries again */ }
    };
    timer = setInterval(run, 6 * 60 * 60 * 1000);
    timer.unref?.();
    setTimeout(run, 60 * 1000).unref?.();
}

module.exports = {
    PREFIX, welcomeDm, ratingScreen, checkinDm, exitDm, inboxMessage, settingsScreen, summaryScreen,
    sendWelcomeDm, sendExitSurvey, tickCheckins, postToInbox, quickSetup, handle,
    openSettings, openSummary, start
};
