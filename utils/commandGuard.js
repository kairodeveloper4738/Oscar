const { MessageFlags } = require('discord.js');
const { canModerate } = require('./permissions');
// requireModeration() below is the "may use
// this command at all" tier ONLY - it is not, and must never be
// treated as, a hierarchy check. Any command that then acts on a
// specific member or role must additionally call
// assertCanModerateMember() / assertCanManageRole() (or the lower-level
// canManageMember()/canManageRole() + their bot-side counterparts) from
// ./permissions before touching that member/role. See the CORE
// SECURITY PRINCIPLE notes in utils/permissions.js - Administrator
// satisfies the tier check here but must never bypass the hierarchy
// layer there.
async function requireGuild(i){ if(!i.guild){await i.reply({content:'This command can only be used in a server.',flags:MessageFlags.Ephemeral});return false;} return true; }
async function requireModeration(i){ if(!(await requireGuild(i))) return false; if(!canModerate(i.member)){await i.reply({content:'You do not have permission to use this moderation command.',flags:MessageFlags.Ephemeral});return false;} return true; }
module.exports={requireGuild,requireModeration};
