'use strict';

const {
    SlashCommandBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');
const {
    CATEGORY_DESCRIPTIONS,
    getMeta,
    permissionLabel,
    memberCanUseCommand,
    buildVisibleCategories
} = require('../utils/commandMeta');

// Discord hard-caps select menus at 25 options. If a category ever
// grows past that, show the first 25 and say so rather than crashing -
// see requirement to paginate/degrade gracefully instead of failing.
const MAX_SELECT_OPTIONS = 25;

function homeEmbed(categories) {
    const totalCommands = [...categories.values()]
        .reduce((sum, list) => sum + list.length, 0);

    return embeds.base()
        .setTitle('Oscar Help')
        .setDescription(
            'Everything you can do with Oscar.\n\n' +
            'Pick a category below to see its commands, or run ' +
            '`/help command:<name>` to jump straight to one. ' +
            'Quick text versions of many commands are listed with `!help`.'
        )
        .addFields({
            name: 'Available commands',
            value: `${totalCommands} command${totalCommands === 1 ? '' : 's'} across ${categories.size} categor${categories.size === 1 ? 'y' : 'ies'}.`
        });
}

function categorySelectRow(categories, selected) {
    const options = [...categories.keys()].slice(0, MAX_SELECT_OPTIONS).map(category =>
        new StringSelectMenuOptionBuilder()
            .setLabel(category)
            .setValue(category)
            .setDescription((CATEGORY_DESCRIPTIONS[category] || 'Oscar commands.').slice(0, 100))
            .setDefault(category === selected)
    );

    const select = new StringSelectMenuBuilder()
        .setCustomId('oscar_help_sel:category')
        .setPlaceholder('Choose a category…')
        .addOptions(options);

    return new ActionRowBuilder().addComponents(select);
}

function commandSelectRow(category, commands) {
    const options = commands.slice(0, MAX_SELECT_OPTIONS).map(command =>
        new StringSelectMenuOptionBuilder()
            .setLabel(`/${command.data.name}`)
            .setValue(command.data.name)
            .setDescription((command.data.description || 'No description.').slice(0, 100))
    );

    const select = new StringSelectMenuBuilder()
        .setCustomId(`oscar_help_sel:command:${category}`)
        .setPlaceholder(`Choose a command in ${category}…`)
        .addOptions(options);

    return new ActionRowBuilder().addComponents(select);
}

function homeButtonRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('oscar_help_btn:home')
            .setLabel('Categories')
            .setStyle(ButtonStyle.Secondary)
    );
}

function categoryEmbed(category, commands) {
    const overflow = commands.length > MAX_SELECT_OPTIONS;
    const shown = commands.slice(0, MAX_SELECT_OPTIONS);

    const lines = shown.map(command =>
        `**/${command.data.name}** - ${command.data.description || 'No description.'}`
    );

    const embed = embeds.base()
        .setTitle(category)
        .setDescription(
            (CATEGORY_DESCRIPTIONS[category] || 'Oscar commands.') + '\n\n' + lines.join('\n')
        );

    if (overflow) {
        embed.addFields({
            name: 'Note',
            value: `Showing the first ${MAX_SELECT_OPTIONS} of ${commands.length} commands. Use \`/help command:<name>\` for the rest.`
        });
    }

    return embed;
}

function commandDetailEmbed(command) {
    const meta = getMeta(command);
    const json = command.data.toJSON();

    const fields = [
        { name: 'Category', value: meta.category, inline: true },
        { name: 'Permission', value: permissionLabel(command), inline: true }
    ];

    if (meta.usage) {
        fields.push({ name: 'Usage', value: `\`${meta.usage}\``, inline: false });
    }

    const subcommands = (json.options || []).filter(o => o.type === 1 || o.type === 2);
    if (subcommands.length) {
        fields.push({
            name: 'Subcommands',
            value: subcommands.map(o => `\`${o.name}\` - ${o.description || ''}`).join('\n').slice(0, 1024)
        });
    }

    if (meta.examples.length) {
        fields.push({
            name: 'Examples',
            value: meta.examples.map(e => `\`${e}\``).join('\n')
        });
    }

    if (meta.relatedCommands.length) {
        fields.push({
            name: 'Related commands',
            value: meta.relatedCommands.map(c => `\`/${c}\``).join(', ')
        });
    }

    return embeds.base()
        .setTitle(`/${command.data.name}`)
        .setDescription(command.data.description || 'No description.')
        .addFields(fields);
}

function notFoundEmbed() {
    return embeds.error(
        'Command not found',
        'That command doesn\'t exist, or you don\'t have permission to use it.'
    );
}

module.exports = {
    meta: {
        category: 'Getting Started',
        usage: '/help [command]',
        examples: ['/help', '/help command:ban']
    },

    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('Browse everything you can do with Oscar.')
        .addStringOption(option =>
            option
                .setName('command')
                .setDescription('Look up a specific command')
                .setRequired(false)
                .setAutocomplete(true)
        ),

    async execute(interaction) {
        const requested = interaction.options.getString('command');

        if (requested) {
            const command = interaction.client.commands.get(requested.toLowerCase());

            if (!command || !memberCanUseCommand(command, interaction)) {
                return interaction.reply({
                    embeds: [notFoundEmbed()],
                    flags: MessageFlags.Ephemeral
                });
            }

            return interaction.reply({
                embeds: [commandDetailEmbed(command)],
                flags: MessageFlags.Ephemeral
            });
        }

        const categories = buildVisibleCategories(interaction.client, interaction);

        if (!categories.size) {
            return interaction.reply({
                content: 'No commands are currently available to you here.',
                flags: MessageFlags.Ephemeral
            });
        }

        return interaction.reply({
            embeds: [homeEmbed(categories)],
            components: [categorySelectRow(categories)],
            flags: MessageFlags.Ephemeral
        });
    },

    async autocomplete(interaction) {
        const focused = (interaction.options.getFocused() || '').toLowerCase();

        const matches = [...interaction.client.commands.values()]
            .filter(command => memberCanUseCommand(command, interaction))
            .filter(command =>
                command.data.name.includes(focused) ||
                (command.data.description || '').toLowerCase().includes(focused)
            )
            .slice(0, 25)
            .map(command => ({
                name: `/${command.data.name} - ${(command.data.description || '').slice(0, 80)}`,
                value: command.data.name
            }));

        await interaction.respond(matches);
    },

    // Routed from events/interactionCreate.js for any component whose
    // customId starts with "oscar_help_" - mirrors the existing
    // oscar_voice_* dynamic-prefix pattern instead of
    // introducing a new dispatch mechanism.
    async handleInteraction(interaction) {
        const categories = buildVisibleCategories(interaction.client, interaction);

        if (interaction.isButton() && interaction.customId === 'oscar_help_btn:home') {
            return interaction.update({
                embeds: [homeEmbed(categories)],
                components: categories.size ? [categorySelectRow(categories)] : []
            });
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'oscar_help_sel:category') {
            const category = interaction.values[0];
            const commands = categories.get(category) || [];

            if (!commands.length) {
                return interaction.update({
                    embeds: [homeEmbed(categories)],
                    components: categories.size ? [categorySelectRow(categories)] : []
                });
            }

            return interaction.update({
                embeds: [categoryEmbed(category, commands)],
                components: [
                    categorySelectRow(categories, category),
                    commandSelectRow(category, commands)
                ]
            });
        }

        if (interaction.isStringSelectMenu() && interaction.customId.startsWith('oscar_help_sel:command:')) {
            const category = interaction.customId.split(':')[2];
            const commandName = interaction.values[0];
            const command = interaction.client.commands.get(commandName);

            if (!command || !memberCanUseCommand(command, interaction)) {
                return interaction.update({
                    embeds: [notFoundEmbed()],
                    components: categories.size ? [categorySelectRow(categories, category)] : []
                });
            }

            return interaction.update({
                embeds: [commandDetailEmbed(command)],
                components: [homeButtonRow()]
            });
        }

        return interaction.deferUpdate().catch(() => {});
    }
};
