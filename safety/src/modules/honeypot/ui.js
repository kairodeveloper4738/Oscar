const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const emojis = require('../../utils/emojis');

const WHY_ID = 'oscar_honeypot_why';
const RED = 0xed4245;

const text = (content) => new TextDisplayBuilder().setContent(content);
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const headingEmoji = (name) => emojis.resolveMarkup(name);

// 24 -> "24-hour", 72 -> "3-day"
function fmtDuration(hours) {
  return hours > 48 && hours % 24 === 0 ? `${hours / 24}-day` : `${hours}-hour`;
}

// What Oscar does to a member who triggers the honeypot, as part of a sentence.
function actionSentence(s) {
  const days = s.honeypotBanDays ?? 0;
  switch (s.honeypotAction ?? 'timeout') {
    case 'delete': return 'takes no further action';
    case 'kick': return '**kicks** the account from the server';
    case 'softban': return '**softbans** the account (removes it from the server and deletes its recent messages)';
    case 'ban': return days > 0 ? `**bans** the account for **${days} day${days === 1 ? '' : 's'}**` : '**bans** the account';
    default: return `applies a **${fmtDuration(s.honeypotTimeoutHours ?? 24)} timeout**`;
  }
}

function plainTextSentence(s) {
  switch (s.honeypotPlainText ?? 'delete') {
    case 'punish': return 'Every message sent here is treated as a honeypot trigger, including plain text.';
    case 'ignore': return 'Plain text is allowed here. Uploads, images, stickers, GIFs, polls, embeds and links are treated as honeypot triggers.';
    default: return 'Plain text messages are deleted automatically with no further action. Uploads, images, stickers, GIFs, polls, embeds and links are treated as honeypot triggers.';
  }
}

function buildPanel(s, guildName = 'this server') {
  const infoEmoji = emojis.resolve('oscar_info');
  const button = new ButtonBuilder()
    .setCustomId(WHY_ID)
    .setLabel('Why am I seeing this?')
    .setStyle(ButtonStyle.Secondary);
  if (infoEmoji) button.setEmoji({ id: infoEmoji.id, name: infoEmoji.name, animated: infoEmoji.animated });

  const warning = headingEmoji('oscar_warning');
  const shield = headingEmoji('oscar_shield');
  const title = `${warning ? `${warning} ` : ''}HONEYPOT SAFETY CHANNEL`;
  const securityTitle = `${shield ? `${shield} ` : ''}Channel security`;
  const container = new ContainerBuilder()
    .setAccentColor(RED)
    .addTextDisplayComponents(
      text(
        `# ${title}\n\n` +
          `This is a protected **${guildName} honeypot channel**.\n\n` +
          `${plainTextSentence(s)} Do not use this channel for normal conversation.`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `### ${securityTitle}\n` +
          'Compromised accounts and automated raid tools often send files, links and other content here to spread spam or malicious links.\n\n' +
          `When a trigger is detected, Oscar deletes the message, records the event in the configured security log, ` +
          ((s.honeypotPurgeMinutes ?? 10) > 0 ? `removes the account's messages from the previous ${s.honeypotPurgeMinutes ?? 10} minutes, ` : '') +
          `and ${actionSentence(s)}.` +
          ((s.honeypotAction ?? 'timeout') === 'timeout' ? ' The action is a timeout, not a ban.' : '') +
          (s.honeypotDm === false ? '' : " A warning is also sent by DM when the user's privacy settings allow it.") +
          '\n\nIf you believe your account was used without your permission, secure your account and contact the server staff through the usual support channel.',
      ),
    )
    .addActionRowComponents(new ActionRowBuilder().addComponents(button));

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildInfo(guildName = 'this server') {
  const info = headingEmoji('oscar_info');
  const shield = headingEmoji('oscar_shield');
  const container = new ContainerBuilder()
    .setAccentColor(RED)
    .addTextDisplayComponents(
      text(
        `## ${info ? `${info} ` : ''}Why this channel is protected\n` +
          `This is a honeypot channel for **${guildName}**. It helps identify compromised accounts, spam bots and scripted raid activity. Do not use this channel for normal conversation.`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `### ${shield ? `${shield} ` : ''}What happens when a message is sent\n` +
          'Oscar deletes the message, logs the event, cleans up the account’s recent messages and applies the action the server chose. A DM warning is attempted when possible.\n\n' +
          'If you did not send the content, secure your Discord account, review authorized apps and contact the server staff through its support channel.',
      ),
    );

  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
}

async function handleButton(interaction) {
  if (interaction.customId === WHY_ID) {
    return interaction.reply(buildInfo(interaction.guild ? interaction.guild.name : 'this server'));
  }
}

module.exports = { buildPanel, buildInfo, handleButton, fmtDuration, actionSentence, plainTextSentence, WHY_ID, RED };
