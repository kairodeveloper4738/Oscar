const { EmbedBuilder } = require('discord.js');
const app = require('../config/app');
const db = require('./database');
const embeds = require('../utils/embeds');
async function log(guild, payload){
  if(!guild) return;
  const cfg=db.guild(guild.id); const id=cfg.log_channel_id; if(!id) return;
  const ch=guild.channels.cache.get(id); if(!ch?.isTextBased()) return;
  const embed=new EmbedBuilder().setColor(payload.color||embeds.COLORS.primary).setTitle(payload.title||'Oscar Audit');
  if(payload.description) embed.setDescription(payload.description); if(payload.fields) embed.addFields(payload.fields);
  await ch.send({embeds:[embed]}).catch(()=>{});
}
module.exports={log};
