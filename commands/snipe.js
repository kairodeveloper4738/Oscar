'use strict';

const {
    SlashCommandBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags
} = require('discord.js');

const snipe = require('../services/snipe');
const { canUseStaff, isAdministrator } = require('../utils/permissions');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

// LIMITS
//
// Embed description limit is 4096; keep headroom. Per-entry content is
// trimmed when several messages share a page so a page always fits.

const SINGLE_CONTENT_LIMIT = 3500;
const LIST_CONTENT_LIMIT = 700;
const PAGE_DESCRIPTION_LIMIT = 4000;
const MAX_ENTRIES_PER_PAGE = 5;
const MAX_ATTACHMENT_LINKS = 5;

// Formatting

function truncate(text, limit) {
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function unix(ms) {
    return Math.floor(ms / 1000);
}

function formatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentLines(row) {
    const shown = row.attachmentList.slice(0, MAX_ATTACHMENT_LINKS).map(attachment => {
        const name = String(attachment.name).replace(/[[\]]/g, '');
        const size = formatSize(attachment.size);

        return `[${name}](${attachment.url})${size ? ` (${size})` : ''}`;
    });

    const extra = row.attachmentList.length - shown.length;

    if (extra > 0) {
        shown.push(`and ${extra} more`);
    }

    return shown;
}

function deleterText(row) {
    return row.deleter_id ? `<@${row.deleter_id}>` : 'Unknown';
}

// One message, full detail.
function buildSingleEmbed(row) {
    const fields = [
        { name: 'Author', value: `<@${row.author_id}>`, inline: true },
        { name: 'Channel', value: `<#${row.channel_id}>`, inline: true },
        {
            name: 'Deleted',
            value: `<t:${unix(row.deleted_at)}:F> (<t:${unix(row.deleted_at)}:R>)`,
            inline: false
        },
        { name: 'Deleted by', value: deleterText(row), inline: true }
    ];

    const attachments = attachmentLines(row);

    if (attachments.length) {
        fields.push({
            name: 'Attachments',
            value: truncate(attachments.join('\n'), 1024),
            inline: false
        });
    }

    return embeds
        .card({
            title: 'Deleted Message',
            description: row.content
                ? truncate(row.content, SINGLE_CONTENT_LIMIT)
                : '*No text content.*',
            fields,
            color: embeds.COLORS.neutral,
        });
}

// One entry inside a multi-message page.
function buildBlock(row, number) {
    const lines = [
        `**${number}. Author:** <@${row.author_id}>  **Channel:** <#${row.channel_id}>`,
        `**Deleted:** <t:${unix(row.deleted_at)}:R>  **Deleted by:** ${deleterText(row)}`
    ];

    if (row.content) {
        lines.push(
            truncate(row.content, LIST_CONTENT_LIMIT)
                .split('\n')
                .map(line => `> ${line}`)
                .join('\n')
        );
    }

    const attachments = attachmentLines(row);

    if (attachments.length) {
        lines.push(`**Attachments:** ${attachments.join(', ')}`);
    }

    if (!row.content && !attachments.length) {
        lines.push('> *No text content.*');
    }

    return lines.join('\n');
}

/**
 * Split rows (newest first) into pages that always fit an embed
 * description. Entries keep their global numbering across pages.
 */
function buildPages(rows) {
    const pages = [];
    let current = [];
    let length = 0;

    rows.forEach((row, index) => {
        const block = buildBlock(row, index + 1);
        const added = block.length + 2; // blank line between entries

        if (
            current.length &&
            (current.length >= MAX_ENTRIES_PER_PAGE || length + added > PAGE_DESCRIPTION_LIMIT)
        ) {
            pages.push(current);
            current = [];
            length = 0;
        }

        current.push(block);
        length += added;
    });

    if (current.length) {
        pages.push(current);
    }

    return pages;
}

function buildPageEmbed(pages, pageIndex, authorId) {
    const header = authorId ? `**Author filter:** <@${authorId}>\n\n` : '';

    return embeds
        .card({
            title: 'Deleted Messages',
            description: header + pages[pageIndex].join('\n\n'),
            color: embeds.COLORS.neutral,
        });
}

function buildRow(page, totalPages, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('snipe_prev')
            .setLabel('Previous')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled || page <= 0),
        new ButtonBuilder()
            .setCustomId('snipe_next')
            .setLabel('Next')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled || page >= totalPages - 1)
    );
}

// Command

module.exports = {
    data: new SlashCommandBuilder()
        .setName('snipe')
        .setDescription('Show recently deleted messages from today.')
        .addIntegerOption(option =>
            option
                .setName('count')
                .setDescription('How many of the latest deleted messages to show (default 1).')
                .setMinValue(1)
                .setMaxValue(snipe.MAX_COUNT)
                .setRequired(false)
        )
        .addBooleanOption(option =>
            option
                .setName('all')
                .setDescription("Show every deleted message from today.")
                .setRequired(false)
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Only show messages written by this user (administrators only).')
                .setRequired(false)
        ),

    meta: {
        category: 'Staff',
        staffOnly: true,
        usage: '/snipe [count] [all] [user]',
        examples: ['/snipe', '/snipe count:3', '/snipe all:true', '/snipe user:@member'],
        relatedCommands: ['staffactivity']
    },

    async execute(interaction) {

        if (!interaction.guild) {
            return interaction.reply({
                content: 'This command can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Same staff gate as /staffactivity and the moderation commands.
        if (!canUseStaff(interaction.member)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const filterUser = interaction.options.getUser('user');

        // The author filter exposes one member's deleted messages, so
        // it needs the real Administrator permission, not just staff.
        if (filterUser && !isAdministrator(interaction.member)) {
            return interaction.reply({
                content: 'You do not have permission to use this option.',
                flags: MessageFlags.Ephemeral
            });
        }

        const all = interaction.options.getBoolean('all') === true;
        const count = interaction.options.getInteger('count');

        if (all && count !== null) {
            return interaction.reply({
                content: 'Use either count or all, not both.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Discord already enforces the range client-side; this is the
        // server-side check.
        if (
            count !== null &&
            (!Number.isInteger(count) || count < 1 || count > snipe.MAX_COUNT)
        ) {
            return interaction.reply({
                content: 'Please provide a valid number.',
                flags: MessageFlags.Ephemeral
            });
        }

        try {

            const result = snipe.getDeleted(interaction.guild.id, {
                limit: count ?? 1,
                all,
                authorId: filterUser?.id ?? null
            });

            if (!result.rows.length) {
                return interaction.reply({
                    content: filterUser
                        ? 'No deleted messages found for this user.'
                        : 'No deleted messages found.',
                    flags: MessageFlags.Ephemeral
                });
            }


            // A single message gets the detailed layout.
            if (result.rows.length === 1) {
                return interaction.reply({
                    embeds: [buildSingleEmbed(result.rows[0])],
                    flags: MessageFlags.Ephemeral
                });
            }

            const pages = buildPages(result.rows);
            let page = 0;

            await interaction.reply({
                embeds: [buildPageEmbed(pages, page, filterUser?.id)],
                components: pages.length > 1 ? [buildRow(page, pages.length)] : [],
                flags: MessageFlags.Ephemeral
            });

            if (pages.length <= 1) {
                return;
            }

            // Collector scoped to this one reply (same approach as /lb).
            const message = await interaction.fetchReply();

            const collector = message.createMessageComponentCollector({
                filter: i => i.user.id === interaction.user.id,
                time: 120_000
            });

            collector.on('collect', async buttonInteraction => {
                page = Math.min(
                    pages.length - 1,
                    Math.max(0, page + (buttonInteraction.customId === 'snipe_next' ? 1 : -1))
                );

                await buttonInteraction.update({
                    embeds: [buildPageEmbed(pages, page, filterUser?.id)],
                    components: [buildRow(page, pages.length)]
                });
            });

            collector.on('end', async () => {
                try {
                    await interaction.editReply({
                        components: [buildRow(page, pages.length, true)]
                    });
                } catch {
                    // Reply may no longer exist - nothing to clean up.
                }
            });

        } catch (error) {

            // Details go to the log only, never to Discord.
            log.error('Snipe command failed', error);

            const payload = {
                content: 'Something went wrong while fetching deleted messages.',
                flags: MessageFlags.Ephemeral
            };

            try {
                if (interaction.replied || interaction.deferred) {
                    await interaction.followUp(payload);
                } else {
                    await interaction.reply(payload);
                }
            } catch (replyError) {
                log.error('Snipe error response failed', replyError);
            }
        }
    },

    // Exposed for tests/snipe.test.js.
    _internals: { buildPages, buildSingleEmbed, buildBlock }
};
