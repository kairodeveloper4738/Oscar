const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { resolveMember, respond } = require('../utils/response');
const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');
const embeds = require('../utils/embeds');
const tempBans = require('../services/tempBans');
const { parseDuration, formatDuration } = require('../utils/duration');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('ban')
        .setDescription('Ban a member from the server.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.BanMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('The member to ban.')
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for the ban.')
                .setRequired(false)
        )
        .addStringOption(option =>
            option
                .setName('duration')
                .setDescription('Unban automatically after this long, for example 12h, 7d or 1d12h.')
                .setMaxLength(20)
                .setRequired(false)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser('user');
        const reason =
            interaction.options.getString('reason') || 'No reason provided.';

        // resolveMember() only defers (ephemerally, as an invisible
        // placeholder) on the rare path that actually needs a live
        // fetch() - the cache covers the common case with zero
        // network cost and zero timeout risk. respond() below then
        // restores whichever visibility each branch asks for
        // regardless of whether that placeholder defer happened.
        const durationInput = interaction.options.getString('duration');
        const durationMs = durationInput ? parseDuration(durationInput) : 0;

        if (durationInput && !durationMs) {
            return interaction.reply({
                content: 'I could not read that duration. Use something like 12h, 7d or 1d12h (up to 365 days).',
                flags: require('discord.js').MessageFlags.Ephemeral
            });
        }

        const { member, deferred } = await resolveMember(interaction, user.id);

        if (!member) {
            return respond(interaction, deferred, {
                content: 'That user is not in this server.'
            }, { ephemeral: true });
        }

        // Centralized security check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without BanMembers - it is NOT the security
        // layer. This checks (in order): actor is authorized to use
        // moderation commands at all, actor outranks the target
        // under Oscar's custom staff hierarchy (self and the
        // server owner are always denied, equal position is always
        // denied, Administrator does not bypass this), and the bot
        // itself can actually act on the target by Discord's real
        // hierarchy.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return respond(interaction, deferred, {
                content: denyMessage(check)
            }, { ephemeral: true });
        }

        if (!member.bannable) {
            return respond(interaction, deferred, {
                content: 'I cannot ban this member. Check my role position and permissions.'
            }, { ephemeral: true });
        }

        try {
            await member.ban({ reason });

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    user.id,
                    interaction.user.id,
                    durationMs ? 'TEMPBAN' : 'BAN',
                    reason,
                    durationMs
                );
            } catch (caseError) {
                console.error('Ban case logging error:', caseError);
            }

            if (durationMs) {
                tempBans.add(interaction.guild.id, user.id, Date.now() + durationMs);
            }

            const fields = [
                { name: 'Member', value: `${user}\n\`${user.tag}\``, inline: true },
                { name: 'Moderator', value: `${interaction.user}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            if (durationMs) {
                fields.push({ name: 'Duration', value: `${formatDuration(durationMs)}, unbanned <t:${Math.floor((Date.now() + durationMs) / 1000)}:R>`, inline: false });
            }

            fields.push({ name: 'Reason', value: reason, inline: false });

            const embed = embeds.card({
                title: durationMs ? 'Member temporarily banned' : 'Member banned',
                description: `**${user.tag}** has been banned from the server.`,
                color: embeds.COLORS.danger,
                fields
            });

            await respond(interaction, deferred, {
                embeds: [embed]
            });
        } catch (error) {
            console.error('Ban command error:', error);

            await respond(interaction, deferred, {
                content: 'Unable to ban this member.'
            }, { ephemeral: true });
        }
    }
};
