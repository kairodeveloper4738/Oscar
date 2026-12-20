const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const {
    requireModeration
} = require('../utils/commandGuard');
const {
    createCase
} = require('../services/moderation');
const { resolveMember, respond } = require('../utils/response');
const { canManageMember, denyMessage } = require('../utils/permissions');
const warnActions = require('../services/warnActions');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('warn')
        .setDescription(
            'Warn a member and store a permanent moderation case.'
        )
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to warn.')
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for the warning.')
                .setMaxLength(500)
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

        // Self check

        if (user.id === interaction.user.id) {
            return interaction.reply({
                content:
                    'You cannot warn yourself.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Bot check

        if (user.bot) {
            return interaction.reply({
                content:
                    'You cannot warn a bot.',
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

        // Centralized role hierarchy
        //
        // /warn doesn't touch Discord's own moderation APIs on the
        // member (no ban/kick/timeout), so there is no bot-hierarchy
        // dimension to check here - only the actor's authority over
        // this target under Oscar's custom staff hierarchy
        // (server owner and self are always protected, equal
        // position is always denied, Administrator does not bypass
        // this).

        const hierarchyCheck = canManageMember(interaction.member, member);

        if (!hierarchyCheck.ok) {
            return respond(interaction, deferred, {
                content: denyMessage(hierarchyCheck)
            }, { ephemeral: true });
        }

        // Database

        try {
            const warningId =
                db.addWarning(
                    interaction.guild.id,
                    user.id,
                    interaction.user.id,
                    reason
                );

            // Moderation case + audit log
            //
            // The warning row above is the record of truth and has
            // already been committed. createCase() (services/moderation)
            // both writes the mod_cases row and posts the audit-log
            // entry; a failure inside it (e.g. audit channel deleted,
            // missing permissions) must NOT be reported to the
            // moderator as "the warning failed" - it didn't - and
            // must not be retried, which would create a duplicate
            // warning for the same infraction.

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    user.id,
                    interaction.user.id,
                    'WARN',
                    reason
                );
            } catch (caseError) {
                console.error('Warn case logging error:', caseError);
            }

            // DM user

            await user.send(
                `You received a warning in **${interaction.guild.name}**.\n` +
                `Reason: ${reason}` +
                (moderationCase ? `\nCase: #${moderationCase.id}` : '')
            ).catch(() => {});

            // Response

            let autoAction = null;
            try {
                autoAction = await warnActions.apply(
                    interaction.guild,
                    member,
                    db.warnings(interaction.guild.id, user.id).length
                );
            } catch (actionError) {
                console.error('Warn action error:', actionError);
            }

            const fields = [
                { name: 'Warning', value: `#${warningId}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            if (autoAction) {
                fields.push({ name: 'Automatic action', value: autoAction, inline: true });
            }

            fields.push(
                { name: 'Reason', value: reason, inline: false },
                { name: 'Moderator', value: `<@${interaction.user.id}>`, inline: true }
            );

            const warnEmbed = embeds.warning('Warning issued', `<@${user.id}> has been warned.`, {
                fields,
            });

            return respond(interaction, deferred, {
                embeds: [warnEmbed]
            });

        } catch (error) {
            console.error(
                'Warn command error:',
                error
            );

            return respond(interaction, deferred, {
                content:
                    'Unable to create the warning.'
            }, { ephemeral: true });
        }
    }
};