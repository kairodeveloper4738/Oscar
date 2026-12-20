const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');

const file = path.join(DATA_DIR, 'db.json');
let db = { guilds: {} };
let timer = null;

const defaults = {
  serverName: null,
  // Master switch. On by default so protection works as soon as Oscar joins; /safety master pauses it.
  protection: true,
  // When this list has channels in it, auto-mod only runs in those channels.
  enforceChannelIds: [],
  logChannelId: null,
  // Blocking every link is a policy choice, so it starts off. Invites and scam patterns are on.
  antiLink: false,
  antiInvite: true,
  antiSpam: true,
  antiMention: true,
  antiScam: true,
  antiRaid: true,
  // Each kind of event log has its own switch.
  logJoins: true,
  logLeaves: true,
  logMessages: true, // edits, deletes and bulk deletes
  logRoles: true,
  eventLogChannelId: null, // optional separate channel for message delete / bulk delete / role logs
  // Rate rules. Each has: how many are allowed, the window (seconds) and the timeout (seconds).
  // Going OVER the allowed amount inside the window = message removed + timeout. Change with /safety limit.
  // GIFs, stickers and attachments are limited separately.
  antiGif: true,
  antiSticker: true,
  antiAttachment: true,
  antiDuplicate: true,
  antiEmoji: true,
  antiCaps: false,
  mentionMax: 7,
  mentionWindowSec: 60,
  mentionTimeoutSec: 60,
  gifMax: 7,
  gifWindowSec: 60,
  gifTimeoutSec: 60,
  stickerMax: 7,
  stickerWindowSec: 60,
  stickerTimeoutSec: 60,
  attachMax: 7,
  attachWindowSec: 60,
  attachTimeoutSec: 60,
  emojiMax: 20,
  emojiWindowSec: 60,
  emojiTimeoutSec: 60,

  // excessive capitals: at least capsMinLetters letters, capsPercent % of them upper case
  capsMinLetters: 20,
  capsPercent: 75,
  capsTimeoutSec: 30,

  // same / very similar messages in a row (dupMax = the count that triggers, so 4 = "hi hi hi hi")
  dupMax: 4,
  dupWindowSec: 60,
  dupTimeoutSec: 60,
  dupSimilarity: 85,

  // flood (spamLimit = the count that triggers)
  spamLimit: 5,
  spamWindowSec: 5,
  spamTimeoutSec: 60,

  // anti-raid
  raidJoins: 6,
  raidWindowSec: 10,
  raidModeMinutes: 5,
  raidAction: 'timeout', // timeout | kick | ban
  raidTimeoutMinutes: 60,
  raidPauseInvites: true,
  raidAutoLockdown: false,
  lockdownSaved: null,
  minAccountAgeDays: 0,
  timeoutMinutes: 10,

  // anti-nuke
  antiNuke: false,
  antiBotAdd: false,
  antiDangerousPerms: false,
  nukeLimit: 3,
  nukeWindowSec: 10,
  nukePunishment: 'strip', // strip | kick | ban
  trustedIds: [],
  whitelistedDomains: [],
  exemptRoleIds: [],
  exemptChannelIds: [],
  channelAllow: {}, // channelId -> ['links','gifs','stickers','attachments','invites']
  honeypotChannelIds: [],
  honeypotLogChannelId: null, // when empty, honeypot events go to the normal log channel
  honeypotTimeoutHours: 24,
  honeypotPurgeMinutes: 10,
  // What happens to a member who triggers a honeypot: delete | timeout | kick | softban | ban
  honeypotAction: 'timeout',
  // Plain text in a honeypot: delete (just remove it) | punish (same action as other content) | ignore
  honeypotPlainText: 'delete',
  honeypotDm: true,
  honeypotDmNote: '',
  honeypotBanDeleteDays: 1, // days of messages removed by a ban or softban (0-7)
  honeypotBanDays: 0, // 0 = permanent ban, otherwise a temporary ban of this many days
  honeypotInvite: null, // { code, url, createdByOscar, channelId, ageHours, maxUses, expiresAt, setBy, setAt }
  honeypotInviteChannelId: null,
  honeypotPanels: {}, // honeypot channel id -> panel message id, so the panel can be edited in place
  honeypotAppealChannelId: null, // where appeals are posted. Empty means appeals are off.
};

function load() {
  try {
    if (fs.existsSync(file)) db = { guilds: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    console.error('Failed to load db:', e);
  }
}

function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
}

// Write right now (atomic: temp file, then rename, so a crash mid-write can never corrupt db.json).
function flush() {
  clearTimeout(timer);
  timer = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('Failed to save db:', e);
  }
}

// Switches that used to be a single setting. A server that had the old switch keeps
// its behaviour: every new switch starts with the old value.
const SPLIT = {
  eventLogs: ['logJoins', 'logLeaves', 'logMessages', 'logRoles'],
  antiMedia: ['antiGif', 'antiSticker', 'antiAttachment'],
};

function migrate(g) {
  for (const [old, keys] of Object.entries(SPLIT)) {
    if (g[old] === undefined) continue;
    for (const k of keys) if (g[k] === undefined) g[k] = !!g[old];
    delete g[old];
  }
}

function guild(id) {
  if (!db.guilds[id]) db.guilds[id] = {};
  const g = db.guilds[id];
  migrate(g);
  for (const [k, v] of Object.entries(defaults)) {
    if (g[k] === undefined) g[k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
  }
  return g;
}

module.exports = { load, save, flush, guild, defaults };
