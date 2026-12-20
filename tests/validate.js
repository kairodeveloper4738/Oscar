'use strict';

// Offline structural validation for commands/ and events/.
//
// The previous version of this file only checked that every .js file
// under commands/ and events/ could be require()'d without throwing.
// That catches syntax errors and broken imports, but says nothing
// about whether a "command" actually has the shape Discord.js and
// utils/commandLoader.js expect (`data` + `execute`), whether an
// event module has the shape index.js expects (`name` + `execute`),
// whether two commands register the same name, or whether a module
// ended up in the wrong directory entirely (an event-shaped file
// sitting in commands/, or vice versa).
//
// This does NOT require a Discord token, does NOT connect to
// Discord, and does NOT execute any command/event handler - every
// module is only require()'d (to inspect its exported shape) or, for
// the two top-level entry points, only syntax-checked via `node
// --check` (which never executes the file at all).

const path = require('path');
const { execFileSync } = require('child_process');
const commandLoader = require('../utils/commandLoader');
const { walk } = commandLoader;

let failed = 0;

function fail(message) {
    failed++;
    console.error(`❌ ${message}`);
}

function warn(message) {
    console.warn(`⚠️  ${message}`);
}

// Commands

const commandsDir = path.join(__dirname, '..', 'commands');

const {
    loaded: commandsLoaded,
    skipped: commandsSkipped,
    failed: commandsFailed
} = commandLoader.loadCommands(commandsDir, {
    onInfo: () => {},
    onWarn: message => warn(message),
    onError: (message, error) => fail(`${message}\n   ${error.message}`)
});

failed += commandsFailed;

// loadCommands() above is the same code path index.js and
// deploy-commands.js use, so it already enforces the core shape
// (data exists, data.name is a non-empty string, data.toJSON is a
// function, execute is a function) and treats a require() throw as a
// hard failure. What it does NOT do is fail the process on a
// duplicate command name (by design - it logs a warning and lets the
// later one win, since that's the right behavior at runtime), or
// flag a module that looks like it belongs in events/ instead. Both
// are real bugs worth catching here, so re-walk the raw files for
// those two checks specifically.
const seenNames = new Set();
let duplicateNames = 0;

walk(commandsDir, (fullPath, file) => {
    if (!file.endsWith('.js')) return;
    if (file.endsWith('.tmp') || file.endsWith('.bak') || file.startsWith('~')) return;

    let mod;
    try {
        mod = require(fullPath);
    } catch {
        return; // already reported by loadCommands() above
    }

    if (mod && typeof mod.name === 'string' && typeof mod.execute === 'function' && !mod.data) {
        fail(`Event-shaped module found in commands/: ${fullPath} (has 'name' + 'execute' but no 'data' - belongs in events/, not commands/)`);
        return;
    }

    if (!mod || !mod.data || typeof mod.execute !== 'function') {
        return; // already reported/counted as skipped or failed by loadCommands()
    }

    const name = typeof mod.data.name === 'string' ? mod.data.name.toLowerCase() : null;

    if (!name) {
        return;
    }

    if (seenNames.has(name)) {
        duplicateNames++;
        fail(`Duplicate command name "/${name}" registered again at ${fullPath}`);
    } else {
        seenNames.add(name);
    }
});

console.log(
    `Commands: ${commandsLoaded} loaded, ${commandsSkipped} skipped, ${commandsFailed} failed to load, ${duplicateNames} duplicate name(s).`
);

// Events

const eventsDir = path.join(__dirname, '..', 'events');

let eventsLoaded = 0;
let eventsInvalid = 0;

walk(
    eventsDir,
    (fullPath, file) => {
        if (!file.endsWith('.js')) return;

        let mod;
        try {
            mod = require(fullPath);
        } catch (error) {
            fail(`Failed to load event ${fullPath}\n   ${error.message}`);
            eventsInvalid++;
            return;
        }

        if (mod && mod.data) {
            fail(`Command-shaped module found in events/: ${fullPath} (has 'data' - belongs in commands/, not events/)`);
            eventsInvalid++;
            return;
        }

        if (!mod || typeof mod.name !== 'string' || !mod.name.length || typeof mod.execute !== 'function') {
            fail(`Invalid event module (needs a string 'name' and a function 'execute'): ${fullPath}`);
            eventsInvalid++;
            return;
        }

        eventsLoaded++;
    },
    (directory, error) => {
        fail(`Failed to read event directory ${directory}\n   ${error.message}`);
    }
);

console.log(`Events: ${eventsLoaded} loaded, ${eventsInvalid} invalid.`);

// Entry points (index.js / deploy-commands.js)
//
// Both exit the process (or throw) at module scope when
// DISCORD_TOKEN/CLIENT_ID are missing, which they always will be in
// an offline check - require()-ing them directly would "fail" here
// for a reason that has nothing to do with correctness. `node
// --check` parses the file without ever executing it, which is
// exactly the offline guarantee this script needs.

for (const file of ['index.js', 'deploy-commands.js']) {
    const fullPath = path.join(__dirname, '..', file);

    try {
        execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
    } catch (error) {
        fail(`Syntax error in ${file}\n   ${(error.stderr || error.message).toString()}`);
    }
}

// Result

console.log(failed ? `${failed} problem(s) found.` : 'All checks passed.');
process.exitCode = failed ? 1 : 0;
