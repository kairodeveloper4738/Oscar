const {
    SlashCommandBuilder,
    PermissionFlagsBits
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { resolveMember, respond } = require('../utils/response');
const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('softban')
        .setDescription('Ban and immediately unban a member to remove their messages.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.BanMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to softban')
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for the softban')
                .setMaxLength(512)
                .setRequired(false)
        ),

    async execute(interaction) {
        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const user =
            interaction.options.getUser('user');

        const reason =
            interaction.options.getString('reason') ||
            'No reason provided.';

        // Member check

        // resolveMember() only defers (ephemerally, as an invisible
        // placeholder) on the rare path that actually needs a live
        // fetch() - the cache covers the common case with zero
        // network cost and zero timeout risk. respond() below then
        // restores whichever visibility each branch asks for
        // regardless of whether that placeholder defer happened.
        const { member, deferred } = await resolveMember(interaction, user.id);

        if (!member) {
            return respond(interaction, deferred, {
                content: 'Member not found in this server.'
            }, { ephemeral: true });
        }

        // Self / bot checks

        if (user.id === interaction.user.id) {
            return respond(interaction, deferred, {
                content: 'You cannot softban yourself.'
            }, { ephemeral: true });
        }

        if (user.id === interaction.client.user.id) {
            return respond(interaction, deferred, {
                content: 'I cannot softban myself.'
            }, { ephemeral: true });
        }

        // Centralized hierarchy check
        //
        // requireModeration() above only checked the actor's "may
        // use this command" tier. This additionally enforces
        // Oscar's custom staff hierarchy for THIS target and the
        // bot's real Discord-hierarchy ability to act on it.
        // Administrator does not bypass this.

        const hierarchyCheck = await assertCanModerateMember(interaction.member, member);

        if (!hierarchyCheck.ok) {
            return respond(interaction, deferred, {
                content: denyMessage(hierarchyCheck)
            }, { ephemeral: true });
        }

        // Ban check

        if (!member.bannable) {
            return respond(interaction, deferred, {
                content:
                    'I cannot softban this member. Their highest role may be equal to or higher than mine.'
            }, { ephemeral: true });
        }

        // Softban

        try {
            await member.ban({
                deleteMessageSeconds: 86400,
                reason: `Softban by ${interaction.user.tag}: ${reason}`
            });

            await interaction.guild.members.unban(
                user.id,
                `Softban removal by ${interaction.user.tag}: ${reason}`
            );

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    user.id,
                    interaction.user.id,
                    'SOFTBAN',
                    reason
                );
            } catch (caseError) {
                console.error('Softban case logging error:', caseError);
            }

            const fields = [
                { name: 'Member', value: `${user}\n\`${user.tag}\``, inline: true },
                { name: 'Moderator', value: `${interaction.user}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            fields.push({ name: 'Reason', value: reason, inline: false });

            await respond(interaction, deferred, {
                embeds: [embeds.card({
                    title: 'Member softbanned',
                    description: `**${user.tag}** has been softbanned. Their messages were removed and they can rejoin.`,
                    color: embeds.COLORS.danger,
                    fields
                })]
            });

        } catch (error) {
            console.error(
                'Softban command error:',
                error
            );

            if (!interaction.replied) {
                await respond(interaction, deferred, {
                    content:
                        'Unable to softban the member. Make sure I have the Ban Members permission and a high enough role.'
                }, { ephemeral: true });
            }
        }
    }
};