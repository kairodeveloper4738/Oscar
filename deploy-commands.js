require('dotenv').config();
const path=require('path');const {REST,Routes}=require('discord.js');const app=require('./config/app'),log=require('./utils/logger');
const commandLoader=require('./utils/commandLoader');
if(!app.token||!app.clientId)throw new Error('DISCORD_TOKEN and CLIENT_ID are required');

// Command discovery/validation is shared with index.js's runtime loader
// (utils/commandLoader.js) so the deploy script and the running bot can
// never register a different set of commands than the one that's actually
// loaded and executable.
const { commands: loadedCommands, loaded, skipped, failed } = commandLoader.loadCommands(
    path.join(__dirname, 'commands'),
    {
        onInfo: message => log.info(message),
        onWarn: message => log.warn(message),
        onError: (message, error) => log.error(message, error)
    }
);
log.info(`Command loader complete: ${loaded} loaded, ${skipped} skipped, ${failed} failed.`);
for (const file of require('fs').readdirSync(path.join(__dirname, 'safety', 'src', 'commands')).filter(f => f.endsWith('.js'))) {
    const command = require(path.join(__dirname, 'safety', 'src', 'commands', file));
    if (command?.data?.name && !loadedCommands.has(command.data.name)) loadedCommands.set(command.data.name, command);
}
const commands = commandLoader.toCommandData(loadedCommands, {
    onWarn: message => log.warn(message),
    onError: (message, error) => log.error(message, error)
});
(async()=>{
    const rest=new REST({version:'10'}).setToken(app.token);
    const me=await rest.get(Routes.user());
    log.info(`Authenticated as ${me.username} (${me.id})`);
    if(String(me.id)!==String(app.clientId)){
        throw new Error(`CLIENT_ID does not match the bot token. Token belongs to application ${me.id}, but CLIENT_ID is ${app.clientId}.`);
    }
    await rest.put(Routes.applicationCommands(app.clientId), { body: commands });
    log.info(`Registered ${commands.length} global commands.`);
    console.log(`\\nOscar deployment complete: ${commands.length} commands.`);
})().catch(e=>{log.error('Deployment failed',e);process.exitCode=1});
