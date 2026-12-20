'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', '..', '..', 'assets', 'emojis');
const HASHES = path.join(require('./paths').DATA_DIR, 'emoji-hashes.json');

// Every PNG in assets/emojis is an Oscar application emoji. The names are
// discovered from the assets so new branded emojis are synced automatically.
const EMOJI_NAMES = Object.freeze(
  (fs.existsSync(DIR) ? fs.readdirSync(DIR) : [])
    .filter((file) => file.toLowerCase().endsWith('.png'))
    .map((file) => path.basename(file, path.extname(file)))
    .filter((name) => /^[a-z0-9_]{2,32}$/i.test(name))
    .sort(),
);
const NAME_SET = new Set(EMOJI_NAMES);

// Kept as a compatibility export for existing checks/integrations. There are
// deliberately no Unicode fallbacks: if an application emoji is unavailable,
// Oscar leaves the emoji out rather than displaying a generic symbol.
const FALLBACK = Object.freeze(Object.fromEntries(EMOJI_NAMES.map((name) => [name, ''])));
const ready = new Map(); // exact name -> Discord ApplicationEmoji

function keyFor(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const raw = name.trim();
  const key = raw.startsWith('oscar_') ? raw : `oscar_${raw}`;
  return NAME_SET.has(key) ? key : null;
}

function markup(emoji) {
  if (!emoji?.id || !emoji?.name) return '';
  return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
}

function resolve(name) {
  const key = keyFor(name);
  if (!key) return null;
  return ready.get(key) || null;
}

function e(name) {
  return markup(resolve(name));
}

function resolveMarkup(name) {
  return e(name);
}

function parse(value) {
  if (!value || typeof value !== 'string') return undefined;
  const match = /^<(a?):([A-Za-z0-9_]{2,32}):(\d+)>$/.exec(value.trim());
  if (match) return { animated: Boolean(match[1]), name: match[2], id: match[3] };
  return { name: value.trim() };
}

function missingApplicationEmojis() {
  return EMOJI_NAMES.filter((name) => !resolve(name));
}

function setupInstructions(missing = missingApplicationEmojis()) {
  if (!missing.length) return '';
  return `Oscar could not load ${missing.length} application emoji${missing.length === 1 ? '' : 's'} (${missing.map((name) => `\`${name}\``).join(', ')}). The bot owner should check the application's emoji access and restart Oscar. No server emoji upload or per-server configuration is required.`;
}

function readHashes() {
  try {
    return JSON.parse(fs.readFileSync(HASHES, 'utf8'));
  } catch {
    return {};
  }
}

async function sync(client) {
  if (!client?.application?.emojis) throw new Error('Discord application emoji manager is unavailable.');

  try {
    const existing = await client.application.emojis.fetch();
    const byName = new Map();
    for (const emoji of existing.values()) {
      if (NAME_SET.has(emoji.name)) byName.set(emoji.name, emoji);
    }

    // Drop stale in-memory references when an application emoji was deleted
    // outside Oscar; a subsequent upload failure must not leave its dead ID in use.
    for (const name of EMOJI_NAMES) {
      if (!byName.has(name)) ready.delete(name);
    }

    const hashes = readHashes();
    let uploaded = 0;
    let reused = 0;
    let failed = 0;

    for (const name of EMOJI_NAMES) {
      const file = path.join(DIR, `${name}.png`);
      let buffer;
      try {
        buffer = fs.readFileSync(file);
      } catch (error) {
        failed++;
        console.error(`Could not read Oscar emoji asset ${name}:`, error.message);
        continue;
      }

      const hash = crypto.createHash('sha1').update(buffer).digest('hex');
      const old = byName.get(name);
      if (old && hashes[name] === hash) {
        ready.set(name, old);
        reused++;
        continue;
      }

      try {
        // Application emoji names are unique. Replace changed assets only
        // after the old one is removed; on failure the resolver stays text-only.
        if (old) {
          await client.application.emojis.delete(old);
          byName.delete(name);
          ready.delete(name);
        }
        const created = await client.application.emojis.create({ attachment: buffer, name });
        ready.set(name, created);
        hashes[name] = hash;
        uploaded++;
      } catch (error) {
        failed++;
        console.error(`Could not sync Oscar application emoji ${name}:`, error.message);
        // If an unchanged old emoji still exists, keep using it. Never invent
        // an ID or fall back to a server emoji / Unicode symbol.
        if (old && byName.has(name)) ready.set(name, old);
      }
    }

    try {
      fs.mkdirSync(path.dirname(HASHES), { recursive: true });
      fs.writeFileSync(HASHES, JSON.stringify(hashes, null, 2));
    } catch (error) {
      console.error('Could not save Oscar emoji asset hashes:', error.message);
    }

    const missing = missingApplicationEmojis();
    console.log(`Oscar application emojis: ${ready.size}/${EMOJI_NAMES.length} ready (${uploaded} uploaded, ${reused} reused, ${failed} failed).`);
    if (missing.length) console.warn(setupInstructions(missing));
    return { total: EMOJI_NAMES.length, ready: ready.size, uploaded, reused, failed, missing };
  } catch (error) {
    console.error('Oscar application emoji sync failed:', error.message);
    return { total: EMOJI_NAMES.length, ready: ready.size, uploaded: 0, reused: 0, failed: EMOJI_NAMES.length, missing: missingApplicationEmojis(), error };
  }
}

module.exports = {
  e,
  sync,
  parse,
  markup,
  resolve,
  resolveMarkup,
  EMOJI_NAMES,
  FALLBACK,
  missingApplicationEmojis,
  setupInstructions,
};
