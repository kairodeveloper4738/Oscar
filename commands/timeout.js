const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { resolveMember, respond } = require('../utils/response');
const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('timeout')
        .setDescription('Timeout a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to timeout.')
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option
                .setName('minutes')
                .setDescription('Timeout duration in minutes.')
                .setMinValue(1)
                .setMaxValue(40320)
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for the timeout.')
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

        const minutes =
            interaction.options.getInteger('minutes');

        const reason =
            interaction.options.getString('reason') ||
            'No reason provided.';

        // Self / bot checks

        if (user.id === interaction.user.id) {
            return interaction.reply({
                content: 'You cannot timeout yourself.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (user.id === interaction.client.user.id) {
            return interaction.reply({
                content: 'I cannot timeout myself.',
                flags: MessageFlags.Ephemeral
            });
        }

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
                content:
                    'That user is not a member of this server.'
            }, { ephemeral: true });
        }

        // Centralized hierarchy check
        //
        // requireModeration() above only checked the actor's "may
        // use this command" tier. This additionally enforces
        // Oscar's custom staff hierarchy for THIS target (self/
        // owner always denied, equal position always denied,
        // Administrator does not bypass this) and the bot's real
        // Discord-hierarchy ability to act on the target.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return respond(interaction, deferred, {
                content: denyMessage(check)
            }, { ephemeral: true });
        }

        if (!member.moderatable) {
            return respond(interaction, deferred, {
                content:
                    "I can't timeout this member. Their highest role may be equal to or higher than mine."
            }, { ephemeral: true });
        }

        // Timeout

        try {
            await member.timeout(
                minutes * 60 * 1000,
                `Timeout by ${interaction.user.tag}: ${reason}`
            );

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    user.id,
                    interaction.user.id,
                    'TIMEOUT',
                    reason,
                    minutes * 60 * 1000
                );
            } catch (caseError) {
                console.error('Timeout case logging error:', caseError);
            }

            const fields = [
                { name: 'Member', value: `${user}\n\`${user.tag}\``, inline: true },
                { name: 'Duration', value: `${minutes} minute${minutes === 1 ? '' : 's'}`, inline: true },
                { name: 'Moderator', value: `${interaction.user}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            fields.push({ name: 'Reason', value: reason, inline: false });

            return respond(interaction, deferred, {
                embeds: [embeds.card({
                    title: 'Member timed out',
                    description: `**${user.tag}** has been timed out.`,
                    color: embeds.COLORS.warning,
                    fields
                })]
            });

        } catch (error) {
            console.error(
                'Timeout command error:',
                error
            );

            return respond(interaction, deferred, {
                content:
                    'Unable to timeout this member. Make sure I have the Moderate Members permission and a high enough role.'
            }, { ephemeral: true });
        }
    }
};