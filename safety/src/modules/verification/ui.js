const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const { e, parse } = require('../../utils/emojis');
const { serverName } = require('../../utils/branding');

const START_ID = 'oscarv_start';
const INFO_ID = 'oscarv_info';

const text = c => new TextDisplayBuilder().setContent(c);
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const hex = h => parseInt(String(h || '#57f287').replace('#', ''), 16) || 0x57f287;

const MODE_TEXT = {
  button: 'Press the button below to verify yourself and unlock the rest of the server.',
  captcha: 'Press the button below and solve a quick human check to unlock the rest of the server.',
  web: 'Press the button below, then sign in with Discord on our secure verification page to unlock the rest of the server.',
};

function buildPanel(guild, c) {
  const p = c.panel;
  const name = serverName(guild);
  const body = (p.description || MODE_TEXT[c.mode]).replace(/\{server\}/gi, name);
  // Older server configurations may contain a server-owned custom emoji ID.
  // Keep administrator-selected Unicode emoji, but always use Oscar's own
  // application emoji for custom Discord emoji markup.
  const configuredButtonEmoji = p.buttonEmoji;
  const buttonEmoji = configuredButtonEmoji && !/^<a?:[A-Za-z0-9_]+:\d+>$/.test(configuredButtonEmoji.trim())
    ? configuredButtonEmoji
    : e('verified');

  const verifyButton = new ButtonBuilder()
    .setCustomId(START_ID)
    .setLabel(p.buttonLabel || 'Verify')
    .setStyle(ButtonStyle.Success);
  const infoButton = new ButtonBuilder()
    .setCustomId(INFO_ID)
    .setLabel('Why verify?')
    .setStyle(ButtonStyle.Secondary);
  const verifyEmoji = parse(buttonEmoji);
  const infoEmoji = parse(e('info'));
  if (verifyEmoji) verifyButton.setEmoji(verifyEmoji);
  if (infoEmoji) infoButton.setEmoji(infoEmoji);
  const row = new ActionRowBuilder().addComponents(verifyButton, infoButton);

  const container = new ContainerBuilder()
    .setAccentColor(hex(p.color))
    .addTextDisplayComponents(text(`# ${e('verified')} ${p.title || 'Verify to enter'}\n\n${body}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `${e('shield')} This keeps bots, raiders and ban-evaders out of **${name}**.` +
          (c.mode === 'web'
            ? `\n${e('lock')} Quick Discord sign-in, with staff-only security checks. Tap **Why verify?** for details.`
            : '')
      )
    )
    .addActionRowComponents(row);

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildInfo(guild, c) {
  const name = serverName(guild);
  const lines = [
    `## ${e('shield')} Why am I being asked to verify?`,
    `**${name}** is a community we want to keep safe and friendly. Verification keeps out bots, raiders and scam accounts, and stops banned members from slipping back in with a new account. It only takes a moment.`,
    '',
    `${e('user')} We check that your account looks like a normal, real account.`,
  ];
  if (c.mode === 'captcha') lines.push(`${e('captcha')} You solve a small human check.`);
  if (c.mode === 'web') {
    lines.push(
      `${e('globe')} You sign in with Discord on a web page. We only ask for the **identify** permission (your name and avatar). We can't read your messages, servers, email or friends.`,
      `${e('lock')} For security, your IP address is kept for staff only, to spot alt accounts and ban evasion. It is never shown to other members.`
    );
  }
  lines.push('', 'If something looks unusual, a staff member may take a quick look. That is normal and nothing to worry about.');
  return { content: lines.join('\n'), flags: MessageFlags.Ephemeral };
}

module.exports = { buildPanel, buildInfo, START_ID, INFO_ID };
