const {
    SlashCommandBuilder,
    PermissionFlagsBits
} = require("discord.js");
const { resolveMember, respond } = require("../utils/response");
const { createCase } = require("../services/moderation");
const { assertCanModerateMember, denyMessage } = require("../utils/permissions");
const embeds = require("../utils/embeds");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("kick")
        .setDescription("Kick a member from Oscar.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.KickMembers
        )
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("Member to kick.")
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName("reason")
                .setDescription("Reason for the kick.")
                .setRequired(false)
                .setMaxLength(500)
        ),

    async execute(interaction) {
        const user =
            interaction.options.getUser("user");

        const reason =
            interaction.options.getString("reason") ||
            "No reason provided.";

        // Fetch member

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
                    "That user is not a member of this server."
            }, { ephemeral: true });
        }

        // Centralized security check
        //
        // setDefaultMemberPermissions() only hides the command from
        // members without KickMembers - it is NOT the security
        // layer. This checks: actor authorization tier, actor's
        // custom-hierarchy authority over this specific target
        // (self/owner always denied, equal position always denied,
        // Administrator does not bypass this), and the bot's actual
        // Discord-hierarchy ability to kick this target.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return respond(interaction, deferred, {
                content: denyMessage(check)
            }, { ephemeral: true });
        }

        // Kickable check

        if (!member.kickable) {
            return respond(interaction, deferred, {
                content:
                    "I can't kick this member. Check my role hierarchy and permissions."
            }, { ephemeral: true });
        }

        // Kick

        try {
            await member.kick(
                `Kicked by ${interaction.user.tag}: ${reason}`
            );

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    user.id,
                    interaction.user.id,
                    'KICK',
                    reason
                );
            } catch (caseError) {
                console.error('Kick case logging error:', caseError);
            }

            const fields = [
                {
                    name: "Member",
                    value: `${user}\n\`${user.tag}\``,
                    inline: true
                },
                {
                    name: "Moderator",
                    value: `${interaction.user}`,
                    inline: true
                }
            ];

            if (moderationCase) {
                fields.push({
                    name: "Case",
                    value: `#${moderationCase.id}`,
                    inline: true
                });
            }

            fields.push({
                name: "Reason",
                value: reason,
                inline: false
            });

            const embed = embeds.card({
                title: "Member kicked",
                description: `**${user.tag}** has been removed from the server.`,
                color: embeds.COLORS.danger,
                fields
            });

            return respond(interaction, deferred, {
                embeds: [embed]
            });

        } catch (error) {
            console.error(
                `Failed to kick ${user.tag}:`,
                error
            );

            return respond(interaction, deferred, {
                content:
                    "Unable to kick this member. Check my permissions and role hierarchy."
            }, { ephemeral: true });
        }
    }
};
