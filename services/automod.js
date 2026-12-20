const app=require('../config/app'),db=require('./database'),{check}=require('../utils/cooldowns');
const badWords=require('./badWords');
// Word filter runs whenever the server has words on its list.
// Flood, mention and link rules live in the protection module (AutoMod on the dashboard).
async function handle(message){if(!message.guild||message.author.bot)return false;if(!message.member?.permissions?.has('ManageMessages')&&badWords.match(message.guild.id,message.content)){await message.delete().catch(()=>{});return {type:'filter'}}return false}
module.exports={handle};
