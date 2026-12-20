const { SlashCommandBuilder, InteractionContextType } = require('discord.js');

const leveling = require('../services/leveling');
const embeds = require('../utils/embeds');

const BAR = 14;

function bar(share) {
    const filled = Math.max(0, Math.min(BAR, Math.round(share * BAR)));
    return '\u2588'.repeat(filled) + '\u2591'.repeat(BAR - filled);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('rank')
        .setDescription('Show your level, or another member\'s.')
        .setContexts(InteractionContextType.Guild)
        .addUserOption(option =>
            option.setName('user').setDescription('Member to look up.')),

    meta: {
        category: 'Utility',
        usage: '/rank [user]',
        examples: ['/rank', '/rank @user'],
        relatedCommands: ['levels']
    },

    async execute(interaction) {
        const user = interaction.options.getUser('user') ?? interaction.user;
        const stats = leveling.progress(interaction.guildId, user.id);

        const embed = embeds.card({
            title: user.username,
            thumbnail: user.displayAvatarURL(),
            description: `${bar(stats.xp / stats.need)}\n${stats.xp} / ${stats.need} XP`,
            fields: [
                { name: 'Level', value: String(stats.level), inline: true },
                { name: 'Rank', value: `#${stats.rank}`, inline: true },
                { name: 'Messages', value: String(stats.messages), inline: true }
            ]
        });

        return interaction.reply({ embeds: [embed] });
    }
};
