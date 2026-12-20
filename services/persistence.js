'use strict';

// PERSISTENCE / SAVE SYSTEM
//
// Railway's container filesystem is wiped on every restart and
// redeploy. Anything stored outside a mounted Volume (tickets,
// ticket staff roles, panel settings...)
// silently resets. This module makes saving explicit and safe:
//
//   - restoreIfMissing(): runs BEFORE the database opens. If the
//     live data is missing but a snapshot exists, it is restored.
//   - saveAll(): flushes SQLite (WAL checkpoint), takes a
//     consistent snapshot of every database + JSON store into
//     <data>/backups/<timestamp>/ and refreshes backups/latest/.
//   - startAutosave(): runs saveAll() on an interval.
//   - saveAll() is also called on SIGTERM/SIGINT (Railway sends
//     SIGTERM before every restart/redeploy).
//   - buildBackupZip(): in-memory zip, for downloading from the
//     /save command (off-Railway safety copy).
//
// None of this helps unless <data> is on a Railway Volume. See
// status().persistent and the /save command, which warn if not.

const fs = require('fs');
const path = require('path');
const app = require('../config/app');
const { createZip } = require('../utils/zip');

const DATA_DIR = app.paths.data;
const BACKUP_DIR = app.paths.backups;
const LATEST_DIR = path.join(BACKUP_DIR, 'latest');

const SQLITE_FILES = ['oscar.sqlite'];
const JSON_FILES = [
    'tickets.json',
    'panelConfig.json',
    'serverNumbers.json'
];

const KEEP_SNAPSHOTS = 10;
const DEFAULT_AUTOSAVE_MS = 5 * 60 * 1000;

let autosaveTimer = null;
let saving = null; // in-flight promise, so overlapping saves coalesce
let lastSave = null; // { at, reason, ok, files, bytes, error }

function log() {
    // Lazy: logger itself needs config, and this module is loaded
    // very early (before anything else) by index.js.
    return require('../utils/logger');
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function stamp(date = new Date()) {
    return date.toISOString().replace(/[:.]/g, '-');
}

function sizeOf(file) {
    try {
        return fs.statSync(file).size;
    } catch {
        return 0;
    }
}

// Restore (must run before services/database.js is required)

function restoreIfMissing() {
    const restored = [];

    try {
        if (!fs.existsSync(LATEST_DIR)) return restored;

        ensureDir(DATA_DIR);

        for (const name of [...SQLITE_FILES, ...JSON_FILES]) {
            const live = path.join(DATA_DIR, name);
            const snap = path.join(LATEST_DIR, name);

            if (fs.existsSync(live) || !fs.existsSync(snap)) continue;

            fs.copyFileSync(snap, live);
            restored.push(name);
        }

        if (restored.length) {
            log().warn(`Restored from latest snapshot: ${restored.join(', ')}`);
        }
    } catch (error) {
        log().error('Snapshot restore failed', error);
    }

    return restored;
}

// Save

function openDatabases() {
    // Only touch databases that are already loaded; never open
    // (and thereby create) one just to save it.
    const dbs = [];

    try {
        dbs.push({ name: 'oscar.sqlite', db: require('./database').db });
    } catch {}

    return dbs;
}

async function doSave(reason) {
    const startedAt = Date.now();
    const dir = path.join(BACKUP_DIR, stamp());
    const files = [];

    ensureDir(dir);
    ensureDir(LATEST_DIR);

    // 1. Flush WAL into the main db files and take a consistent
    //    online snapshot (better-sqlite3's backup API).
    for (const { name, db } of openDatabases()) {
        try {
            db.pragma('wal_checkpoint(TRUNCATE)');
        } catch (error) {
            log().warn(`WAL checkpoint failed for ${name}: ${error.message}`);
        }

        await db.backup(path.join(dir, name));
        files.push(name);
    }

    // 2. JSON stores (written atomically elsewhere, so a plain
    //    copy is consistent).
    for (const name of JSON_FILES) {
        const source = path.join(DATA_DIR, name);
        if (!fs.existsSync(source)) continue;

        fs.copyFileSync(source, path.join(dir, name));
        files.push(name);
    }

    // 3. Refresh backups/latest (what restoreIfMissing() reads).
    for (const name of files) {
        fs.copyFileSync(path.join(dir, name), path.join(LATEST_DIR, name));
    }

    fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ savedAt: new Date().toISOString(), reason, files }, null, 2)
    );

    prune();

    const bytes = files.reduce((sum, name) => sum + sizeOf(path.join(dir, name)), 0);

    lastSave = {
        at: Date.now(),
        reason,
        ok: true,
        files,
        bytes,
        ms: Date.now() - startedAt,
        folder: path.basename(dir)
    };

    return lastSave;
}

function prune() {
    try {
        const folders = fs
            .readdirSync(BACKUP_DIR, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && entry.name !== 'latest')
            .map(entry => entry.name)
            .sort();

        for (const old of folders.slice(0, Math.max(0, folders.length - KEEP_SNAPSHOTS))) {
            fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
        }
    } catch (error) {
        log().warn(`Snapshot prune failed: ${error.message}`);
    }
}

function saveAll(reason = 'manual') {
    if (saving) return saving;

    saving = doSave(reason)
        .catch(error => {
            lastSave = { at: Date.now(), reason, ok: false, error: error.message };
            log().error(`Save failed (${reason})`, error);
            return lastSave;
        })
        .finally(() => {
            saving = null;
        });

    return saving;
}

// Autosave

function startAutosave(intervalMs = Number(process.env.AUTOSAVE_MS) || DEFAULT_AUTOSAVE_MS) {
    if (autosaveTimer) return;

    autosaveTimer = setInterval(() => {
        saveAll('autosave');
    }, Math.max(30_000, intervalMs));

    autosaveTimer.unref?.();

    if (!app.paths.persistent) {
        log().warn(
            'No persistent volume detected (DATA_DIR / RAILWAY_VOLUME_MOUNT_PATH not set). ' +
            'Data WILL reset on every Railway restart. Attach a Volume to fix this.'
        );
    }
}

function stopAutosave() {
    if (autosaveTimer) clearInterval(autosaveTimer);
    autosaveTimer = null;
}

// Downloadable backup + status

function buildBackupZip() {
    const entries = [];

    for (const name of [...SQLITE_FILES, ...JSON_FILES]) {
        const file = path.join(LATEST_DIR, name);
        if (fs.existsSync(file)) entries.push({ name, data: fs.readFileSync(file) });
    }

    return entries.length ? createZip(entries) : null;
}

function status() {
    let snapshots = 0;

    try {
        snapshots = fs
            .readdirSync(BACKUP_DIR, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && entry.name !== 'latest').length;
    } catch {}

    return {
        dataDir: DATA_DIR,
        persistent: app.paths.persistent,
        snapshots,
        lastSave,
        autosave: Boolean(autosaveTimer)
    };
}

module.exports = {
    restoreIfMissing,
    saveAll,
    startAutosave,
    stopAutosave,
    buildBackupZip,
    status
};
