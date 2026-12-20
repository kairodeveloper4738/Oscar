const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const responder = require('../services/autoResponder');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const TYPE_NAMES = { contains: 'contains', exact: 'exact message', startswith: 'starts with', word: 'whole word' };

module.exports = {
    data: new SlashCommandBuilder()
        .setName('autoresponse')
        .setDescription('Automatic replies to words or phrases.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('add').setDescription('Reply automatically when a message matches.')
                .addStringOption(o => o.setName('trigger').setDescription('The word or phrase to look for.').setRequired(true).setMaxLength(responder.MAX_TRIGGER))
                .addStringOption(o => o.setName('response').setDescription('What to reply. {user} {username} {server} {channel} work.').setRequired(true).setMaxLength(responder.MAX_RESPONSE))
                .addStringOption(o => o.setName('match').setDescription('How to match. Default: contains.')
                    .addChoices(...responder.MATCH_TYPES.map(value => ({ name: TYPE_NAMES[value], value }))))
                .addIntegerOption(o => o.setName('cooldown').setDescription('Seconds before it can reply in the same channel again. Default: 10.').setMinValue(0).setMaxValue(3600)))
        .addSubcommand(sub =>
            sub.setName('remove').setDescription('Delete an automatic reply.')
                .addStringOption(o => o.setName('trigger').setDescription('The trigger to delete.').setRequired(true).setMaxLength(responder.MAX_TRIGGER)))
        .addSubcommand(sub => sub.setName('list').setDescription('Show the automatic replies.'))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/autoresponse add <trigger> <response>',
        examples: ['/autoresponse add trigger:server ip response:The IP is play.example.net match:contains'],
        relatedCommands: ['tag']
    },

    async execute(interaction) {
        const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return reply('You need the Manage Server permission to use `/autoresponse`.');
        }

        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const rules = responder.list(guildId);
            if (!rules.length) return reply('No automatic replies are set.');

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Automatic replies',
                    description: rules.map(r => `${TYPE_NAMES[r.match_type]}: ${r.trigger.slice(0, 60)}`).join('\n').slice(0, 4000)
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        const trigger = interaction.options.getString('trigger');

        if (sub === 'remove') {
            return reply(responder.remove(guildId, trigger) ? 'Removed that automatic reply.' : 'There is no automatic reply with that trigger.');
        }

        const result = responder.add({
            guildId,
            trigger,
            response: interaction.options.getString('response'),
            matchType: interaction.options.getString('match') ?? 'contains',
            cooldown: interaction.options.getInteger('cooldown') ?? 10
        });

        const messages = {
            added: 'Saved. Oscar will reply when a message matches.',
            exists: 'That trigger already exists. Remove it first to change it.',
            full: `A server can have up to ${responder.MAX_PER_GUILD} automatic replies.`,
            'bad-trigger': 'The trigger cannot be empty.',
            'bad-response': 'The response cannot be empty.',
            'bad-match': 'That match type is not valid.'
        };

        return reply(messages[result]);
    }
};
