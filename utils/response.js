const {MessageFlags}=require('discord.js');
const design=require('./embeds');
// COLORS is kept here (mapped onto the shared design system) so existing
// call sites that read utils/response's COLORS keep working unchanged.
const COLORS={brand:design.COLORS.primary,success:design.COLORS.success,error:design.COLORS.danger,info:design.COLORS.info,warn:design.COLORS.warning};
function embed(title,description,color=COLORS.brand){return design.card({title,description,color})}
async function reply(i,p){if(i.deferred)return i.editReply(p);if(i.replied)return i.followUp(p);return i.reply(p)}
function ephemeral(content){return {content,flags:MessageFlags.Ephemeral}}

// VISIBILITY-PRESERVING MEMBER LOOKUP
//
// Several moderation/info commands need a specific guild member by
// user ID. The member cache covers the common case with zero network
// cost, but a cache miss means a real Discord API round trip with
// unbounded latency - the same failure mode that caused /message's
// DiscordAPIError[10062]. That command only ever sends one reply, so
// deferring it unconditionally was safe. These commands are
// different: they reply publicly on success and ephemerally on
// error, and deferring unconditionally would collapse that
// distinction (an ephemeral defer forces every editReply() on it to
// stay ephemeral, even for what should be a public success message).
//
// resolveMember() only defers - and only ephemerally, as an
// invisible placeholder - on the rare path that actually needs to
// wait on the network. respond() then restores the caller's intended
// visibility regardless of whether that placeholder defer happened:
// a public response after an ephemeral defer is sent as a follow-up
// message instead of an edit, since an edit can't change the
// original response's visibility.

async function resolveMember(interaction, userId) {
    const cached = interaction.guild.members.cache.get(userId);

    if (cached) {
        return { member: cached, deferred: false };
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const member = await interaction.guild.members.fetch(userId).catch(() => null);

    return { member, deferred: true };
}

async function respond(interaction, deferred, payload, options = {}) {
    const wantsEphemeral = !!options.ephemeral;

    if (!deferred) {
        return interaction.reply(
            wantsEphemeral ? { ...payload, flags: MessageFlags.Ephemeral } : payload
        );
    }

    if (wantsEphemeral) {
        // The placeholder defer was already ephemeral, so editing it
        // in place keeps this exactly as private as it would have
        // been without the defer.
        return interaction.editReply(payload);
    }

    // The placeholder defer is ephemeral and can't be turned public by
    // editing it, so close it out with a minimal private ack and
    // deliver the actual public result as a separate follow-up.
    await interaction.editReply({ content: 'Done.' });

    return interaction.followUp(payload);
}

module.exports={COLORS,embed,reply,ephemeral,resolveMember,respond};
