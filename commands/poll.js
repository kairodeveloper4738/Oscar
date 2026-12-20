const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');

const polls = require('../services/polls');
const { canManage } = require('../utils/permissions');

const MAX_OPTIONS = 5;

function builder() {
    const create = sub => {
        sub
            .setName('create')
            .setDescription('Start a poll with up to five options.')
            .addStringOption(option =>
                option.setName('question').setDescription('What are you asking?').setRequired(true).setMaxLength(200));

        for (let n = 1; n <= MAX_OPTIONS; n++) {
            sub.addStringOption(option =>
                option
                    .setName(`option${n}`)
                    .setDescription(`Option ${n}.`)
                    .setRequired(n <= 2)
                    .setMaxLength(60));
        }

        return sub.addIntegerOption(option =>
            option
                .setName('minutes')
                .setDescription('Close the poll after this many minutes (up to 7 days).')
                .setMinValue(1)
                .setMaxValue(10080));
    };

    return new SlashCommandBuilder()
        .setName('poll')
        .setDescription('Create and manage polls.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(create)
        .addSubcommand(sub =>
            sub
                .setName('end')
                .setDescription('Close a poll now.')
                .addIntegerOption(option =>
                    option.setName('id').setDescription('The poll number shown on the poll.').setRequired(true).setMinValue(1)));
}

module.exports = {
    data: builder(),

    meta: {
        category: 'Utility',
        usage: '/poll create <question> <option1> <option2>',
        examples: ['/poll create question:Movie night? option1:Friday option2:Saturday minutes:60'],
        relatedCommands: ['remind']
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'end') {
            const poll = polls.get(interaction.options.getInteger('id'));
            if (!poll || poll.guild_id !== interaction.guildId) {
                return interaction.reply({ content: 'No poll with that number in this server.', flags: MessageFlags.Ephemeral });
            }
            if (poll.closed) {
                return interaction.reply({ content: 'That poll is already closed.', flags: MessageFlags.Ephemeral });
            }
            const allowed =
                poll.created_by === interaction.user.id ||
                canManage(interaction.member, PermissionFlagsBits.ManageMessages);
            if (!allowed) {
                return interaction.reply({
                    content: 'Only the poll creator or someone with Manage Messages can end it.',
                    flags: MessageFlags.Ephemeral
                });
            }
            await polls.finish(interaction.client, poll);
            return interaction.reply({ content: `Poll #${poll.id} is closed.`, flags: MessageFlags.Ephemeral });
        }

        const options = [];
        for (let n = 1; n <= MAX_OPTIONS; n++) {
            const value = interaction.options.getString(`option${n}`);
            if (value && value.trim()) options.push(value.trim());
        }

        if (new Set(options.map(o => o.toLowerCase())).size !== options.length) {
            return interaction.reply({ content: 'Every option has to be different.', flags: MessageFlags.Ephemeral });
        }

        const minutes = interaction.options.getInteger('minutes');
        const endsAt = minutes ? Math.floor(Date.now() / 1000) + minutes * 60 : null;

        const id = polls.create({
            guildId: interaction.guildId,
            channelId: interaction.channelId,
            question: interaction.options.getString('question').trim(),
            options,
            endsAt,
            createdBy: interaction.user.id
        });

        const message = await interaction.reply({ ...polls.render(polls.get(id)), withResponse: true });
        polls.setMessage(id, message.resource.message.id);
    }
};
