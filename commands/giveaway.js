'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    ChannelType
} = require('discord.js');

const giveaways = require('../services/giveaways');
const embeds = require('../utils/embeds');
const { requireModeration } = require('../utils/commandGuard');
const { parseDuration, formatDuration } = require('../utils/time');

// /giveaway - Oscar's giveaway system.
//
// One command, one clear purpose per subcommand, rather than a wall
// of near-duplicate top-level commands. Entry itself is NOT a
// subcommand here - members enter through the "Enter Giveaway"
// button on the announcement message (see handleButton below),
// which is the only path that's actually convenient at scale.

function roleValid(guild, id) {
    return !!id && guild.roles.cache.has(id);
}

async function resolveGiveawayOrReply(interaction, idOption = 'id') {
    const id = interaction.options.getInteger(idOption);
    const giveaway = giveaways.getGiveaway(interaction.guild.id, id);

    if (!giveaway) {
        await interaction.reply({
            content: `No giveaway with ID **${id}** found in this server.`,
            flags: MessageFlags.Ephemeral
        });
        return null;
    }

    return giveaway;
}

module.exports = {
    meta: {
        category: 'Giveaways',
        staffOnly: true,
        usage: '/giveaway create prize:<prize> winners:<n> duration:<1h/1d/1w>',
        examples: [
            '/giveaway create prize:Nitro winners:1 duration:1d',
            '/giveaway reroll id:12 count:1'
        ]
    },

    data: new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('Create and manage Oscar giveaways.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

        .addSubcommand(sub => sub
            .setName('create')
            .setDescription('Create and immediately start a giveaway')
            .addStringOption(o => o.setName('prize').setDescription('What is being given away').setRequired(true).setMaxLength(256))
            .addIntegerOption(o => o.setName('winners').setDescription('Number of winners').setRequired(true).setMinValue(1).setMaxValue(50))
            .addStringOption(o => o.setName('duration').setDescription('How long it runs, e.g. 30m, 12h, 3d, 1w').setRequired(true))
            .addChannelOption(o => o.setName('channel').setDescription('Channel to post in (defaults to this channel)').addChannelTypes(ChannelType.GuildText))
            .addStringOption(o => o.setName('description').setDescription('Extra details shown in the embed').setMaxLength(1000))
            .addStringOption(o => o.setName('image').setDescription('Banner image URL'))
            .addStringOption(o => o.setName('color').setDescription('Hex color, e.g. #22C55E'))
            .addStringOption(o => o.setName('sponsor').setDescription('Sponsor credit line').setMaxLength(200))
            .addUserOption(o => o.setName('host').setDescription('Host to credit (defaults to you)'))
            .addRoleOption(o => o.setName('required_role').setDescription('Role required to enter'))
            .addRoleOption(o => o.setName('blocked_role').setDescription('Role blocked from entering'))
            .addIntegerOption(o => o.setName('min_level').setDescription('Minimum XP level required').setMinValue(1))
            .addIntegerOption(o => o.setName('min_account_days').setDescription('Minimum Discord account age in days').setMinValue(1))
            .addIntegerOption(o => o.setName('min_join_days').setDescription('Minimum time in this server, in days').setMinValue(1))
            .addBooleanOption(o => o.setName('booster_required').setDescription('Restrict entry to Server Boosters'))
            .addIntegerOption(o => o.setName('booster_bonus').setDescription('Extra entry weight for Server Boosters').setMinValue(1).setMaxValue(20))
            .addRoleOption(o => o.setName('bonus_role').setDescription('Role that grants bonus entry weight'))
            .addIntegerOption(o => o.setName('bonus_role_weight').setDescription('Extra entry weight for bonus_role').setMinValue(1).setMaxValue(20))
            .addAttachmentOption(o => o.setName('attachment').setDescription('Image attachment to use as the giveaway banner'))
        )

        .addSubcommand(sub => sub
            .setName('end')
            .setDescription('End a giveaway immediately and draw winners')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('cancel')
            .setDescription('Cancel a giveaway with no winners drawn')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
            .addStringOption(o => o.setName('reason').setDescription('Reason shown in the audit log').setMaxLength(300))
        )

        .addSubcommand(sub => sub
            .setName('pause')
            .setDescription('Temporarily stop accepting new entries')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('resume')
            .setDescription('Resume accepting entries on a paused giveaway')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('reroll')
            .setDescription('Reroll winners for an ended giveaway')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
            .addIntegerOption(o => o.setName('count').setDescription('How many winners to draw (defaults to original winner count)').setMinValue(1).setMaxValue(50))
            .addBooleanOption(o => o.setName('exclude_previous').setDescription('Exclude previous winners from the reroll (default: yes)'))
            .addStringOption(o => o.setName('reason').setDescription('Reason shown in the audit log').setMaxLength(300))
        )

        .addSubcommand(sub => sub
            .setName('entrants')
            .setDescription('View entrant count and a sample of entrants')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('winners')
            .setDescription('View the current winners of an ended giveaway')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('info')
            .setDescription('View full configuration and status of a giveaway')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        )

        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('List giveaways in this server')
            .addStringOption(o => o.setName('status').setDescription('Filter by status').addChoices(
                { name: 'Active', value: 'active' },
                { name: 'Paused', value: 'paused' },
                { name: 'Ended', value: 'ended' },
                { name: 'Cancelled', value: 'cancelled' }
            ))
        )

        .addSubcommand(sub => sub
            .setName('delete')
            .setDescription('Cancel a giveaway and remove its announcement message')
            .addIntegerOption(o => o.setName('id').setDescription('Giveaway ID').setRequired(true).setAutocomplete(true))
        ),

    async autocomplete(interaction) {
        const focused = String(interaction.options.getFocused() ?? '');
        const subcommand = interaction.options.getSubcommand();

        const statusByField = {
            end: null, cancel: null, delete: null, entrants: null, info: null,
            pause: 'active', resume: 'paused', winners: 'ended', reroll: 'ended'
        };

        const status = statusByField[subcommand];
        const list = giveaways.listGiveaways(interaction.guild.id, status, 25);

        const filtered = list.filter(g =>
            String(g.id).includes(focused) || g.prize.toLowerCase().includes(focused.toLowerCase())
        );

        await interaction.respond(
            filtered.slice(0, 25).map(g => ({
                name: `#${g.id} - ${g.prize} (${g.status})`.slice(0, 100),
                value: g.id
            }))
        );
    },

    async execute(interaction) {
        if (!(await requireModeration(interaction))) return;

        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'create') return handleCreate(interaction);
        if (subcommand === 'list') return handleList(interaction);

        const giveaway = await resolveGiveawayOrReply(interaction);
        if (!giveaway) return;

        if (subcommand === 'end') return handleEnd(interaction, giveaway);
        if (subcommand === 'cancel') return handleCancel(interaction, giveaway);
        if (subcommand === 'pause') return handlePause(interaction, giveaway, true);
        if (subcommand === 'resume') return handlePause(interaction, giveaway, false);
        if (subcommand === 'reroll') return handleReroll(interaction, giveaway);
        if (subcommand === 'entrants') return handleEntrants(interaction, giveaway);
        if (subcommand === 'winners') return handleWinners(interaction, giveaway);
        if (subcommand === 'info') return handleInfo(interaction, giveaway);
        if (subcommand === 'delete') return handleDelete(interaction, giveaway);

        return interaction.reply({ content: 'Unknown giveaway subcommand.', flags: MessageFlags.Ephemeral });
    },

    // Routed from events/interactionCreate.js for customId `oscar_giveaway_enter:<id>`.
    async handleButton(interaction) {
        const [, idRaw] = interaction.customId.split(':');
        const id = Number(idRaw);
        const giveaway = giveaways.getGiveaway(interaction.guild.id, id);

        if (!giveaway) {
            return interaction.reply({ content: 'This giveaway no longer exists.', flags: MessageFlags.Ephemeral });
        }

        const result = giveaways.enterGiveaway(giveaway, interaction.member);

        if (!result.ok) {
            const content = result.reason === 'already_entered'
                ? 'You have already entered this giveaway. Good luck!'
                : result.reason;

            return interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }

        await interaction.reply({
            content: `You're entered! ${result.weight > 1 ? `Your entry weight is **${result.weight}x** thanks to your bonuses.` : 'Good luck!'}`,
            flags: MessageFlags.Ephemeral
        });

        // Refresh the entry count shown on the public embed. Not
        // rate-limit-sensitive at normal giveaway entry volumes, but if
        // this ever needs throttling, batch it the same way pingStaffForTicket
        // rate-limits pings rather than editing on every single click.
        await giveaways.refreshGiveawayMessage(interaction.client, giveaway).catch(() => {});
    }
};

// Subcommand handlers

async function handleCreate(interaction) {
    const guild = interaction.guild;
    const prize = interaction.options.getString('prize');
    const winnerCount = interaction.options.getInteger('winners');
    const durationRaw = interaction.options.getString('duration');
    const durationMs = parseDuration(durationRaw);

    if (!durationMs || durationMs < 10_000) {
        return interaction.reply({
            content: 'Invalid duration. Use a number followed by s/m/h/d/w, e.g. `30m`, `12h`, `3d`, `1w` (minimum 10 seconds).',
            flags: MessageFlags.Ephemeral
        });
    }

    if (durationMs > 90 * 86_400_000) {
        return interaction.reply({ content: 'Giveaways can run for at most 90 days.', flags: MessageFlags.Ephemeral });
    }

    const requiredRole = interaction.options.getRole('required_role');
    const blockedRole = interaction.options.getRole('blocked_role');
    const bonusRole = interaction.options.getRole('bonus_role');
    const bonusRoleWeight = interaction.options.getInteger('bonus_role_weight');
    const boosterBonus = interaction.options.getInteger('booster_bonus');

    if (requiredRole && !roleValid(guild, requiredRole.id)) {
        return interaction.reply({ content: 'That required role is not valid in this server.', flags: MessageFlags.Ephemeral });
    }

    let color = null;
    const colorInput = interaction.options.getString('color');
    if (colorInput) {
        const parsed = parseInt(colorInput.replace('#', ''), 16);
        if (!Number.isNaN(parsed)) color = parsed;
    }

    const bonusRules = [];
    if (boosterBonus) bonusRules.push({ type: 'booster', weight: boosterBonus });
    if (bonusRole && bonusRoleWeight) bonusRules.push({ type: 'role', roleId: bonusRole.id, weight: bonusRoleWeight });

    const host = interaction.options.getUser('host') || interaction.user;
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const imageUrl = interaction.options.getString('image');
    const attachment = interaction.options.getAttachment('attachment');

    // Discord's interaction/modal API has no way to accept a file
    // upload from inside the builder itself (modals only support text
    // inputs) - the one place an attachment CAN be supplied is right
    // here, as a command option, per the "design around the
    // limitation rather than inventing unsupported functionality"
    // requirement. Its CDN URL is then just an image URL to the
    // builder from this point on, editable/replaceable like any other.
    let attachmentUrl = null;
    if (attachment) {
        const isImage = attachment.contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(attachment.name || '');
        if (!isImage) {
            return interaction.reply({ content: 'That attachment does not look like an image (png/jpg/gif/webp).', flags: MessageFlags.Ephemeral });
        }
        attachmentUrl = attachment.url;
    }

    // Opens the interactive giveaway builder pre-filled with whatever
    // was supplied on the command line - nothing is created or posted
    // yet. This keeps `/giveaway create prize:... winners:... duration:...`
    // working for staff used to the old one-shot syntax (it just now
    // lands them in the builder for everything else, per the "don't
    // force 20 slash options, but don't break existing habits either"
    // requirement) while still fully supporting a bare
    // `/giveaway create` with nothing but prize/winners/duration.
    const { startBuilder } = require('../services/giveawayBuilder');

    await startBuilder(interaction, {
        prize,
        winnerCount,
        durationMs,
        attachmentUrl,
        prefill: {
            channelId: channel?.isTextBased?.() ? channel.id : null,
            hostId: host.id,
            description: interaction.options.getString('description'),
            imageUrl,
            color,
            sponsor: interaction.options.getString('sponsor'),
            requiredRoleIds: requiredRole ? [requiredRole.id] : [],
            blockedRoleIds: blockedRole ? [blockedRole.id] : [],
            minAccountAgeDays: interaction.options.getInteger('min_account_days') || 0,
            minJoinAgeDays: interaction.options.getInteger('min_join_days') || 0,
            minLevel: interaction.options.getInteger('min_level') || 0,
            boosterRequired: interaction.options.getBoolean('booster_required') || false,
            bonusRules
        }
    });
}

async function handleEnd(interaction, giveaway) {
    if (giveaway.status === 'ended' || giveaway.status === 'cancelled') {
        return interaction.reply({ content: `Giveaway **#${giveaway.id}** is already ${giveaway.status}.`, flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await giveaways.endGiveaway(interaction.client, giveaway, { actorId: interaction.user.id });

    if (!result) {
        return interaction.editReply({ content: 'That giveaway was already ended (likely by the automatic scheduler moments ago).' });
    }

    const winnerText = result.winnerIds.length ? result.winnerIds.map(id => `<@${id}>`).join(', ') : 'No eligible entrants';
    return interaction.editReply({ content: `Giveaway **#${giveaway.id}** ended. Winners: ${winnerText}` });
}

async function handleCancel(interaction, giveaway) {
    if (giveaway.status === 'ended' || giveaway.status === 'cancelled') {
        return interaction.reply({ content: `Giveaway **#${giveaway.id}** is already ${giveaway.status}.`, flags: MessageFlags.Ephemeral });
    }

    const reason = interaction.options.getString('reason');
    await giveaways.cancelGiveaway(interaction.client, giveaway, interaction.user, reason);

    return interaction.reply({ content: `Giveaway **#${giveaway.id}** has been cancelled.`, flags: MessageFlags.Ephemeral });
}

async function handlePause(interaction, giveaway, paused) {
    if (giveaway.status !== 'active' && giveaway.status !== 'paused') {
        return interaction.reply({ content: `Giveaway **#${giveaway.id}** can't be ${paused ? 'paused' : 'resumed'} - it's ${giveaway.status}.`, flags: MessageFlags.Ephemeral });
    }

    const updated = giveaways.setPaused(giveaway, paused, interaction.user.id);
    await giveaways.refreshGiveawayMessage(interaction.client, updated);

    return interaction.reply({ content: `Giveaway **#${giveaway.id}** is now **${updated.status}**.`, flags: MessageFlags.Ephemeral });
}

async function handleReroll(interaction, giveaway) {
    const result = await giveaways.rerollGiveaway(interaction.client, giveaway, {
        count: interaction.options.getInteger('count'),
        excludePrevious: interaction.options.getBoolean('exclude_previous') ?? true,
        performedBy: interaction.user.id,
        reason: interaction.options.getString('reason')
    });

    if (!result.ok) {
        return interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
    }

    const winnerText = result.winnerIds.length ? result.winnerIds.map(id => `<@${id}>`).join(', ') : 'No eligible entrants remained to reroll.';
    return interaction.reply({ content: `Rerolled giveaway **#${giveaway.id}**. New winners: ${winnerText}`, flags: MessageFlags.Ephemeral });
}

async function handleEntrants(interaction, giveaway) {
    const stats = giveaways.getEntryStats(giveaway.id);
    const sample = giveaways.getEntries(giveaway.id, 25);

    const embed = embeds.card({
        title: `Entrants - #${giveaway.id} ${giveaway.prize}`,
        description: `**${stats.entries}** entrant(s), **${stats.totalWeight}** total weighted entries.`,
        fields: sample.length ? [{
            name: `First ${sample.length} entrant(s)`,
            value: sample.map(e => `<@${e.user_id}> (weight ${e.weight})`).join('\n').slice(0, 1024)
        }] : [],
    });

    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleWinners(interaction, giveaway) {
    const winners = giveaways.listWinners(giveaway.id);

    if (!winners.length) {
        return interaction.reply({ content: `Giveaway **#${giveaway.id}** has no recorded winners.`, flags: MessageFlags.Ephemeral });
    }

    const lines = winners.map(w =>
        `<@${w.user_id}> - <t:${Math.floor(w.won_at / 1000)}:f>${w.revoked ? ' *(revoked by reroll)*' : ''}${w.reroll_id ? ' *(from reroll)*' : ''}`
    );

    const embed = embeds.card({
        title: `Winners - #${giveaway.id} ${giveaway.prize}`,
        description: lines.join('\n').slice(0, 4000),
    });

    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleInfo(interaction, giveaway) {
    const stats = giveaways.getEntryStats(giveaway.id);
    const rerolls = giveaways.listRerolls(giveaway.id);

    const fields = [
        { name: 'Status', value: giveaway.status, inline: true },
        { name: 'Host', value: `<@${giveaway.host_id}>`, inline: true },
        { name: 'Channel', value: `<#${giveaway.channel_id}>`, inline: true },
        { name: 'Winners', value: String(giveaway.winner_count), inline: true },
        { name: 'Entries', value: `${stats.entries} (${stats.totalWeight} weighted)`, inline: true },
        { name: 'Created', value: `<t:${Math.floor(giveaway.created_at / 1000)}:f>`, inline: true },
        { name: 'Ends', value: `<t:${Math.floor(giveaway.ends_at / 1000)}:f>`, inline: true }
    ];

    if (giveaway.ended_at) fields.push({ name: 'Ended', value: `<t:${Math.floor(giveaway.ended_at / 1000)}:f>`, inline: true });
    if (giveaway.cancelled_reason) fields.push({ name: 'Cancelled reason', value: giveaway.cancelled_reason });
    if (rerolls.length) fields.push({ name: 'Rerolls', value: String(rerolls.length), inline: true });

    const embed = embeds.card({
        title: `#${giveaway.id} - ${giveaway.prize}`,
        description: giveaway.description || null,
        fields,
    });

    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleList(interaction) {
    const status = interaction.options.getString('status');
    const list = giveaways.listGiveaways(interaction.guild.id, status, 25);

    if (!list.length) {
        return interaction.reply({ content: status ? `No ${status} giveaways found.` : 'No giveaways found in this server.', flags: MessageFlags.Ephemeral });
    }

    const lines = list.map(g => `**#${g.id}** ${g.prize} - ${g.status} - <#${g.channel_id}>`);

    const embed = embeds.card({
        title: `Giveaways${status ? ` - ${status}` : ''}`,
        description: lines.join('\n').slice(0, 4000),
    });

    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleDelete(interaction, giveaway) {
    if (giveaway.status === 'active' || giveaway.status === 'paused') {
        await giveaways.cancelGiveaway(interaction.client, giveaway, interaction.user, 'Deleted by staff');
    }

    const guild = interaction.guild;
    const channel = guild.channels.cache.get(giveaway.channel_id);
    const message = channel && giveaway.message_id
        ? await channel.messages.fetch(giveaway.message_id).catch(() => null)
        : null;

    if (message) await message.delete().catch(() => {});

    return interaction.reply({
        content: `Giveaway **#${giveaway.id}**'s announcement has been removed. The record is kept for history - see \`/giveaway info id:${giveaway.id}\`.`,
        flags: MessageFlags.Ephemeral
    });
}
