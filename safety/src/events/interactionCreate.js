const { MessageFlags } = require('discord.js');
const honeypot = require('../modules/honeypot');
const verification = require('../modules/verification');

module.exports = {
  name: 'interactionCreate',
  async execute(interaction, client) {
    if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith('oscarv_')) {
      return verification.handleInteraction(interaction).catch(err => console.error('Verification error:', err));
    }
    if (interaction.isButton() && interaction.customId.startsWith('oscar_save:')) {
      return client.commands.get('save').handleButton(interaction).catch(err => console.error('Save button error:', err));
    }
    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('oscar_chsel:')) {
      return client.commands.get('safety').handleChannelSelect(interaction).catch(err => console.error('Channel picker error:', err));
    }
    if (interaction.isButton()) {
      return honeypot.handleButton(interaction).catch(err => console.error('Button error:', err));
    }
    if (!interaction.isChatInputCommand()) return;
    const cmd = client.commands.get(interaction.commandName);
    if (!cmd) return;
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    try {
      await cmd.execute(interaction);
    } catch (err) {
      console.error(`Error in /${interaction.commandName}:`, err);
      const msg = { content: 'Something went wrong running that command.', flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) interaction.followUp(msg).catch(() => {});
      else interaction.reply(msg).catch(() => {});
    }
  },
};
