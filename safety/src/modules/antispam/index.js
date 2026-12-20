const rate = require('../../utils/rate');
const { normalize, similarity, fmtSeconds } = require('../../utils/text');

const MENTION_RE = /<@!?\d{15,25}>|<@&\d{15,25}>|@everyone|@here/g;
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>]+/gi;
const GIF_HOSTS = ['tenor.com', 'giphy.com'];

const dupRecent = new Map(); // guild:user -> [{ norm, t, channelId, id }]

function parseUrl(raw) {
  try {
    return new URL(raw.startsWith('www.') ? 'http://' + raw : raw);
  } catch {
    return null;
  }
}

// Tenor / Giphy links (what Discord's GIF picker posts) and direct .gif / .gifv links
function isGifUrl(raw) {
  const u = parseUrl(raw || '');
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (GIF_HOSTS.some(d => host === d || host.endsWith('.' + d))) return true;
  const p = u.pathname.toLowerCase();
  return p.endsWith('.gif') || p.endsWith('.gifv');
}

function isGifAttachment(a) {
  return a.contentType === 'image/gif' || /\.gif$/i.test((a.name || '').trim());
}

function countGifs(message) {
  let attachGifs = 0;
  for (const a of message.attachments.values()) if (isGifAttachment(a)) attachGifs++;
  const urlGifs = (message.content.match(URL_RE) || []).filter(isGifUrl).length;
  let gifs = attachGifs + urlGifs;
  if (!gifs) {
    gifs = message.embeds.filter(e => e.data?.type === 'gifv' || isGifUrl(e.url)).length;
  }
  return { gifs, attachGifs };
}

function countMentions(content) {
  return (content.match(MENTION_RE) || []).length; // counted from the text, so reply pings don't count
}

// Same message / very similar message several times in a row (any channel, inside the window).
function checkDuplicate(message, s, now) {
  if (!s.antiDuplicate) return null;
  // GIF links are covered by the GIF limit; ignore them here so 3 different GIFs aren't seen as "similar"
  const text = (message.content || '').replace(URL_RE, u => (isGifUrl(u) ? '' : u));
  const norm = normalize(text);
  if (!norm) return null;

  const key = `${message.guild.id}:${message.author.id}`;
  const windowMs = s.dupWindowSec * 1000;
  const threshold = s.dupSimilarity / 100;
  const arr = (dupRecent.get(key) || []).filter(e => now - e.t < windowMs);

  const streak = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    if (similarity(arr[i].norm, norm) >= threshold) streak.push(arr[i]);
    else break; // a different message breaks the streak: "hi hi hello hi" is fine
  }

  const current = { norm, t: now, channelId: message.channelId, id: message.id };
  if (streak.length + 1 >= s.dupMax) {
    dupRecent.delete(key);
    return {
      type: 'Repeated messages',
      detail: `${streak.length + 1} same/similar messages in a row`,
      timeoutMs: s.dupTimeoutSec * 1000,
      deleteRefs: [...streak, current].map(e => ({ channelId: e.channelId, id: e.id })),
    };
  }
  arr.push(current);
  dupRecent.set(key, arr.slice(-20));
  return null;
}

const EMOJI = /<a?:\w+:\d+>|\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu;

function countEmojis(content) {
  return (content.match(EMOJI) || []).length;
}

// Shouting: mentions, links and custom emoji are ignored, only real letters count.
function checkCaps(content, s) {
  if (!s.antiCaps) return null;
  const text = content.replace(/<[^>]+>|https?:\/\/\S+/g, '');
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (letters < s.capsMinLetters) return null;
  const upper = (text.match(/\p{Lu}/gu) || []).length;
  const percent = Math.round((upper / letters) * 100);
  if (percent < s.capsPercent) return null;
  return {
    type: 'Excessive caps',
    detail: `${percent}% capital letters in ${letters} letters`,
    timeoutMs: s.capsTimeoutSec * 1000,
  };
}

/**
 * Runs every rate rule for one message. Returns a violation or null.
 * Rules: mentions / GIFs / stickers / attachments per window (going OVER the max = timeout),
 * same-or-similar repeats, and a fast flood check.
 */
function check(message, s, allow = []) {
  const now = Date.now();
  const base = `${message.guild.id}:${message.author.id}`;
  const content = message.content || '';
  const { gifs, attachGifs } = countGifs(message);

  const dup = checkDuplicate(message, s, now);

  const rules = [
    { key: 'mentions', label: 'Mention spam', unit: 'mention(s)', n: s.antiMention ? countMentions(content) : 0, max: s.mentionMax, win: s.mentionWindowSec, to: s.mentionTimeoutSec },
    { key: 'gifs', label: 'GIF spam', unit: 'GIF(s)', n: s.antiGif && !allow.includes('gifs') ? gifs : 0, max: s.gifMax, win: s.gifWindowSec, to: s.gifTimeoutSec },
    { key: 'stickers', label: 'Sticker spam', unit: 'sticker(s)', n: s.antiSticker && !allow.includes('stickers') ? message.stickers.size : 0, max: s.stickerMax, win: s.stickerWindowSec, to: s.stickerTimeoutSec },
    { key: 'emojis', label: 'Emoji spam', unit: 'emoji(s)', n: s.antiEmoji ? countEmojis(content) : 0, max: s.emojiMax, win: s.emojiWindowSec, to: s.emojiTimeoutSec },
    { key: 'attachments', label: 'Attachment spam', unit: 'attachment(s)', n: s.antiAttachment && !allow.includes('attachments') ? Math.max(0, message.attachments.size - attachGifs) : 0, max: s.attachMax, win: s.attachWindowSec, to: s.attachTimeoutSec },
  ];

  // record everything first so the counters stay accurate
  for (const r of rules) r.total = r.n ? rate.add(`${base}:${r.key}`, r.n, r.win * 1000, now) : 0;
  const floodTotal = s.antiSpam ? rate.add(`${base}:flood`, 1, s.spamWindowSec * 1000, now) : 0;

  if (dup) return dup;

  const caps = checkCaps(content, s);
  if (caps) return caps;

  for (const r of rules) {
    if (r.total > r.max) {
      rate.reset(`${base}:${r.key}`);
      return {
        type: r.label,
        detail: `${r.total} ${r.unit} in ${fmtSeconds(r.win)} (max ${r.max})`,
        timeoutMs: r.to * 1000,
      };
    }
  }

  if (s.antiSpam && floodTotal >= s.spamLimit) {
    rate.reset(`${base}:flood`);
    return {
      type: 'Message flood',
      detail: `${floodTotal} messages in ${s.spamWindowSec}s`,
      timeoutMs: s.spamTimeoutSec * 1000,
      purge: true,
    };
  }
  return null;
}

module.exports = { check, isGifUrl, countMentions, countEmojis, checkCaps };
