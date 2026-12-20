'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    AttachmentBuilder,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');
const persistence = require('../services/persistence');
const { isOwner } = require('../utils/permissions');

const PREFIX = 'oscar_data:';

function allowed(interaction) {
    return (
        isOwner(interaction.member || interaction.user) ||
        !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    );
}

function formatBytes(bytes = 0) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function buildPanel(notice) {
    const s = persistence.status();
    const last = s.lastSave;

    const lines = [];

    if (notice) lines.push(notice, '');

    lines.push(
        'Saves tickets, ticket staff roles, panel settings ' +
        'and every other setting to disk, and keeps a snapshot you can restore from.'
    );

    const fields = [
        {
            name: 'Persistent storage',
            value: s.persistent
                ? 'Volume attached. Data survives restarts.'
                : '**No volume detected.** Data resets on every Railway restart. ' +
                  'Add a Volume (mount path `/data`) to your Railway service.',
            inline: false
        },
        {
            name: 'Last save',
            value: last
                ? last.ok
                    ? `<t:${Math.floor(last.at / 1000)}:R> (${last.reason}) - ${last.files.length} files, ${formatBytes(last.bytes)}`
                    : `Failed: ${last.error}`
                : 'Not saved since the bot started.',
            inline: false
        },
        { name: 'Autosave', value: s.autosave ? 'On' : 'Off', inline: true },
        { name: 'Snapshots kept', value: String(s.snapshots), inline: true }
    ];

    const embed = embeds.card({
        title: 'Save Data',
        description: lines.join('\n'),
        fields,
        color: s.persistent ? embeds.COLORS.primary : embeds.COLORS.warning,
    });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${PREFIX}now`)
            .setLabel('Save Now')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`${PREFIX}download`)
            .setLabel('Download Backup')
            .setStyle(ButtonStyle.Secondary)
    );

    return { embeds: [embed], components: [row] };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('save')
        .setDescription('Save all bot data to disk and manage backups.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    meta: {
        category: 'Server Management',
        adminOnly: true,
        usage: '/save',
        examples: ['/save']
    },

    async execute(interaction) {
        if (!allowed(interaction)) {
            return interaction.reply({
                content: 'Only administrators can use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        return interaction.reply({
            ...buildPanel(),
            flags: MessageFlags.Ephemeral
        });
    },

    // Routed from events/interactionCreate.js for `oscar_data:*` buttons.
    async handleButton(interaction) {
        if (!allowed(interaction)) {
            return interaction.reply({
                content: 'Only administrators can use this button.',
                flags: MessageFlags.Ephemeral
            });
        }

        const action = interaction.customId.slice(PREFIX.length);

        if (action === 'now') {
            await interaction.deferUpdate();

            const result = await persistence.saveAll(`manual:${interaction.user.id}`);

            const notice = result.ok
                ? `Saved in ${result.ms}ms.`
                : `Save failed: ${result.error}`;

            return interaction.editReply(buildPanel(notice));
        }

        if (action === 'download') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            // Make sure the download reflects the very latest state.
            await persistence.saveAll(`download:${interaction.user.id}`);

            const zip = persistence.buildBackupZip();

            if (!zip) {
                return interaction.editReply({ content: 'Nothing to back up yet.' });
            }

            const name = `oscar-backup-${new Date().toISOString().slice(0, 10)}.zip`;

            return interaction.editReply({
                content:
                    'Backup attached. Keep it private - it contains your server data.',
                files: [new AttachmentBuilder(zip, { name })]
            });
        }

        return interaction.reply({
            content: 'Unknown save action.',
            flags: MessageFlags.Ephemeral
        });
    }
};
