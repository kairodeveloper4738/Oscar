'use strict';

const fs = require('fs');
const path = require('path');

// Shared command discovery/validation.
//
// index.js (the runtime loader) and deploy-commands.js (the manual
// slash-command deploy script) both need to walk commands/, skip
// known non-command files, and validate that each file exports a
// well-formed { data, execute } pair. That logic used to be
// duplicated in both places - a change to validation rules had to be
// made twice or the two loaders would silently drift. This module is
// the single source of truth for both.

const DEFAULT_SKIP = new Set();

function walk(directory, callback, onError) {
    if (!directory || !fs.existsSync(directory)) {
        return;
    }

    let entries;

    try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        // `callback` here is always a plain (fullPath, file) => {} function,
        // never an object - a `callback.onError?.(...)` call here is
        // always undefined and silently swallows the error. Report it
        // through the dedicated `onError` param instead, falling back to
        // stderr so a filesystem error is never fully silent even if the
        // caller doesn't supply one.
        if (typeof onError === 'function') {
            onError(directory, error);
        } else {
            console.error(`Failed to read directory: ${directory}`, error);
        }
        return;
    }

    for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            walk(fullPath, callback, onError);
        } else {
            callback(fullPath, entry.name);
        }
    }
}

/**
 * Recursively load every command file under `commandsDir`.
 *
 * @param {string} commandsDir Absolute path to the commands/ directory.
 * @param {object} [options]
 * @param {Set<string>} [options.skip] Filenames to skip (non-command modules).
 * @param {(msg: string) => void} [options.onInfo]
 * @param {(msg: string) => void} [options.onWarn]
 * @param {(msg: string, error: Error) => void} [options.onError]
 * @returns {{ commands: Map<string, object>, loaded: number, skipped: number, failed: number }}
 */
function loadCommands(commandsDir, options = {}) {
    const skip = options.skip || DEFAULT_SKIP;
    const onInfo = options.onInfo || (() => {});
    const onWarn = options.onWarn || (() => {});
    const onError = options.onError || (() => {});

    const commands = new Map();

    let loaded = 0;
    let skipped = 0;
    let failed = 0;

    if (!fs.existsSync(commandsDir)) {
        onWarn(`Commands directory does not exist: ${commandsDir}`);
        return { commands, loaded, skipped, failed };
    }

    walk(commandsDir, (fullPath, file) => {
        if (!file.endsWith('.js')) {
            return;
        }

        if (skip.has(file)) {
            onInfo(`Skipped non-command module: ${file}`);
            skipped++;
            return;
        }

        if (file.endsWith('.tmp') || file.endsWith('.bak') || file.startsWith('~')) {
            skipped++;
            return;
        }

        try {
            const resolved = require.resolve(fullPath);
            delete require.cache[resolved];

            const command = require(fullPath);

            if (!command || !command.data || typeof command.execute !== 'function') {
                onWarn(`Skipped invalid command: ${fullPath}`);
                skipped++;
                return;
            }

            if (
                typeof command.data.toJSON !== 'function' ||
                typeof command.data.name !== 'string' ||
                !command.data.name.length
            ) {
                onWarn(`Skipped invalid slash command: ${fullPath}`);
                skipped++;
                return;
            }

            const commandName = command.data.name.toLowerCase();

            if (commands.has(commandName)) {
                onWarn(`Duplicate /${commandName}; replacing previous command.`);
            }

            commands.set(commandName, command);
            loaded++;
            onInfo(`Loaded /${commandName}`);

        } catch (error) {
            failed++;
            onError(`Failed to load command ${fullPath}`, error);
        }
    }, (directory, error) => {
        // Filesystem error while scanning a commands/ subdirectory
        // (permissions, race with a deleted folder, etc.) - surface it
        // through the same onError reporter instead of letting it
        // disappear silently.
        failed++;
        onError(`Failed to read command directory ${directory}`, error);
    });

    return { commands, loaded, skipped, failed };
}

/**
 * Convert a Map of loaded commands into Discord API command payloads,
 * skipping internal handler hosts and reporting any that fail to serialize.
 */
function toCommandData(commands, options = {}) {
    const onWarn = options.onWarn || (() => {});
    const onError = options.onError || (() => {});

    const data = [];

    for (const [commandName, command] of commands) {
        // Internal commands only host button and modal handlers, so they never take a slash command slot.
        if (command.internal === true) continue;

        try {
            const json = command.data.toJSON();

            if (!json || !json.name) {
                onWarn(`Skipped command without a valid name: ${commandName}`);
                continue;
            }

            data.push(json);

        } catch (error) {
            onError(`Failed to convert /${commandName} to Discord format`, error);
        }
    }

    return data;
}

/**
 * How many characters Discord counts in one command definition: the names,
 * descriptions and choice values of the command and everything inside it.
 * Discord rejects a command above 8000.
 */
function definitionSize(json) {
    let total = (json.name?.length ?? 0) + (json.description?.length ?? 0);

    for (const option of json.options ?? []) total += definitionSize(option);
    for (const choice of json.choices ?? []) total += (choice.name?.length ?? 0) + (typeof choice.value === 'string' ? choice.value.length : 0);

    return total;
}

module.exports = { walk, loadCommands, toCommandData, definitionSize };
