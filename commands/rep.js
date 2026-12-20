const {
    SlashCommandBuilder,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const reputation = require('../services/reputation');
const embeds = require('../utils/embeds');
const { formatDuration } = require('../utils/duration');

const quiet = { parse: [] };

module.exports = {
    data: new SlashCommandBuilder()
        .setName('rep')
        .setDescription('Give reputation to members who helped you.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('give').setDescription('Give someone a reputation point. Once every 12 hours.')
                .addUserOption(o => o.setName('user').setDescription('Who to give it to.').setRequired(true))
                .addStringOption(o => o.setName('reason').setDescription('Why.').setMaxLength(reputation.MAX_REASON)))
        .addSubcommand(sub =>
            sub.setName('view').setDescription("A member's reputation.")
                .addUserOption(o => o.setName('user').setDescription('Member (default: you).')))
        .addSubcommand(sub => sub.setName('leaderboard').setDescription('Members with the most reputation.')),

    meta: {
        category: 'Community',
        usage: '/rep give <user>',
        examples: ['/rep give user:@Sam reason:Helped me with my build'],
        relatedCommands: ['rank', 'lb']
    },

    async execute(interaction) {
        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'leaderboard') {
            const rows = reputation.leaderboard(guildId);

            if (!rows.length) {
                return interaction.reply({ content: 'Nobody has any reputation yet.', flags: MessageFlags.Ephemeral });
            }

            return interaction.reply({
                embeds: [embeds.card({ title: 'Reputation', description: rows.map((r, i) => `${i + 1}. <@${r.user_id}> - ${r.points}`).join('\n') })],
                allowedMentions: quiet
            });
        }

        if (sub === 'view') {
            const user = interaction.options.getUser('user') ?? interaction.user;
            const rank = reputation.rankOf(guildId, user.id);
            const recent = reputation.recent(guildId, user.id);

            return interaction.reply({
                embeds: [embeds.card({
                    title: user.username,
                    thumbnail: user.displayAvatarURL(),
                    fields: [
                        { name: 'Reputation', value: String(reputation.points(guildId, user.id)), inline: true },
                        { name: 'Rank', value: rank ? `#${rank}` : 'None', inline: true },
                        ...(recent.length ? [{
                            name: 'Latest',
                            value: recent.map(r => `<@${r.giver_id}> <t:${Math.floor(r.created_at / 1000)}:R>${r.reason ? `: ${r.reason}` : ''}`).join('\n').slice(0, 1000)
                        }] : [])
                    ]
                })],
                allowedMentions: quiet
            });
        }

        const target = interaction.options.getUser('user');
        const result = reputation.give({
            guildId,
            giverId: interaction.user.id,
            receiverId: target.id,
            receiverIsBot: target.bot,
            reason: interaction.options.getString('reason')
        });

        if (!result.ok) {
            const text = {
                self: 'You cannot give reputation to yourself.',
                bot: 'Bots cannot receive reputation.',
                cooldown: `You can give reputation again in ${formatDuration(result.retryMs)}.`
            }[result.reason];

            return interaction.reply({ content: text, flags: MessageFlags.Ephemeral });
        }

        return interaction.reply({
            content: `${interaction.user} gave ${target} a reputation point. They now have ${result.points}.`,
            allowedMentions: { users: [target.id] }
        });
    }
};
