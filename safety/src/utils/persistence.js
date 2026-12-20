const fs = require('fs');
const path = require('path');
const { DATA_DIR, BACKUP_DIR, persistent } = require('./paths');
const { createZip } = require('./zip');

// Saves everything the bot remembers (settings, verification/IP records, emoji hashes) to disk,
// keeps timestamped snapshots, and restores from the newest snapshot if the live files are gone.
// It only protects you across restarts when DATA_DIR is on a Railway Volume (see status().persistent).

const FILES = ['db.json', 'verification.json', 'emoji-hashes.json'];
const LATEST = path.join(BACKUP_DIR, 'latest');
const KEEP = 10;

let timer = null;
let saving = null;
let lastSave = null;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** Run BEFORE store.load(): if a live file is missing but a snapshot has it, bring it back. */
function restoreIfMissing() {
  const restored = [];
  try {
    if (!fs.existsSync(LATEST)) return restored;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    for (const name of FILES) {
      const live = path.join(DATA_DIR, name);
      const snap = path.join(LATEST, name);
      if (fs.existsSync(live) || !fs.existsSync(snap)) continue;
      fs.copyFileSync(snap, live);
      restored.push(name);
    }
    if (restored.length) console.warn(`Restored from latest snapshot: ${restored.join(', ')}`);
  } catch (e) {
    console.error('Snapshot restore failed:', e);
  }
  return restored;
}

function doSave(reason) {
  const t0 = Date.now();

  // write any pending (debounced) changes to disk first
  require('./store').flush();
  require('../modules/verification/data').flush();

  const dir = path.join(BACKUP_DIR, stamp());
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(LATEST, { recursive: true });

  const files = [];
  let bytes = 0;
  for (const name of FILES) {
    const src = path.join(DATA_DIR, name);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(dir, name));
    fs.copyFileSync(src, path.join(LATEST, name));
    bytes += fs.statSync(src).size;
    files.push(name);
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ savedAt: new Date().toISOString(), reason, files }, null, 2));

  // keep only the newest snapshots
  try {
    const old = fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name !== 'latest').map(d => d.name).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(BACKUP_DIR, n), { recursive: true, force: true });
  } catch {}

  lastSave = { ok: true, at: Date.now(), reason, files, bytes, ms: Date.now() - t0 };
  return lastSave;
}

function saveAll(reason = 'manual') {
  try {
    return doSave(reason);
  } catch (e) {
    console.error(`Save failed (${reason}):`, e);
    lastSave = { ok: false, at: Date.now(), reason, error: e.message };
    return lastSave;
  }
}

function startAutosave(ms = Number(process.env.AUTOSAVE_MS) || 5 * 60_000) {
  if (timer) return;
  timer = setInterval(() => saveAll('autosave'), Math.max(30_000, ms));
  timer.unref();
  if (!persistent) console.warn('No persistent volume detected (DATA_DIR / RAILWAY_VOLUME_MOUNT_PATH not set). Data WILL reset on every Railway restart. Attach a Volume.');
}

function buildBackupZip() {
  const entries = [];
  for (const name of FILES) {
    const f = path.join(LATEST, name);
    if (fs.existsSync(f)) entries.push({ name, data: fs.readFileSync(f) });
  }
  return entries.length ? createZip(entries) : null;
}

function status() {
  let snapshots = 0;
  try { snapshots = fs.readdirSync(BACKUP_DIR, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'latest').length; } catch {}
  return { persistent, snapshots, lastSave, autosave: Boolean(timer) };
}

module.exports = { restoreIfMissing, saveAll, startAutosave, buildBackupZip, status };
