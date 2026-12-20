'use strict';

const fs = require('fs');
const path = require('path');

const app = require('../config/app');
const serverNumbers = require('../services/serverNumbers');

const DATA_DIR = app.paths.data;
const DATA_FILE = path.join(DATA_DIR, 'panelConfig.json');

// DEFAULTS
// These are used the first time a guild posts the panel, and are
// what "Reset to Default" restores.

const DEFAULT_PANEL = {
    title: '{server} Support Panel',

    description:
        'Have a question or need assistance? The {server} support team is here to help.\n\n' +
        'Click the button below to open a ticket and let us know what you need.\n\n' +
        'We’ll get back to you as soon as possible.',

    color: '#D4AF37',
    buttonLabel: 'Open a Ticket',
    buttonEmoji: null
};

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(
        DATA_FILE,
        JSON.stringify({ guilds: {} }, null, 2)
    );
}

function load() {
    try {
        const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        data.guilds ||= {};
        return data;
    } catch {
        return { guilds: {} };
    }
}

function save(data) {
    const temp = `${DATA_FILE}.tmp`;

    fs.writeFileSync(
        temp,
        JSON.stringify(data, null, 2),
        'utf8'
    );

    fs.renameSync(temp, DATA_FILE);
}

function getGuildEntry(guildId) {
    const data = load();

    if (!data.guilds[guildId]) {
        data.guilds[guildId] = {
            panel: { ...DEFAULT_PANEL },
            message: null
        };

        save(data);
    }

    return data.guilds[guildId];
}

function getPanelConfig(guildId, guildName = null) {
    const stored = getGuildEntry(guildId).panel || {};

    // Migrate the old built-in copy without overwriting administrator edits.
    const legacyDescription =
        'Have a question or need assistance? Our support team is here to help.\n\n' +
        'Click the button below to open a ticket and let us know what you need.\n\n' +
        'We’ll get back to you as soon as possible.';
    const config = { ...DEFAULT_PANEL, ...stored };
    if (config.title === 'Oscar Support Panel') config.title = DEFAULT_PANEL.title;
    if (config.description === legacyDescription) config.description = DEFAULT_PANEL.description;

    // Keep tokens visible in the editor; resolve them at render time.
    if (guildName) {
        const server = String(guildName).trim() || 'this server';
        for (const key of ['title', 'description', 'buttonLabel']) {
            if (typeof config[key] === 'string') {
                config[key] = config[key]
                    .replace(/\{server\}/gi, server)
                    .replace(/\{guild\}/gi, server);
            }
        }
    }

    return config;
}

function setPanelConfig(guildId, patch) {
    const data = load();

    data.guilds[guildId] ||= {
        panel: { ...DEFAULT_PANEL },
        message: null
    };

    data.guilds[guildId].panel = {
        ...data.guilds[guildId].panel,
        ...patch
    };

    save(data);

    return {
        ...DEFAULT_PANEL,
        ...data.guilds[guildId].panel
    };
}

function resetPanelConfig(guildId) {
    const data = load();

    data.guilds[guildId] ||= {
        panel: {},
        message: null
    };

    data.guilds[guildId].panel = {
        ...DEFAULT_PANEL
    };

    save(data);

    return {
        ...DEFAULT_PANEL
    };
}

function setPanelMessage(guildId, channelId, messageId) {
    const data = load();

    data.guilds[guildId] ||= {
        panel: { ...DEFAULT_PANEL },
        message: null
    };

    data.guilds[guildId].message = {
        channelId,
        messageId
    };

    save(data);

    // A server gets its number the first time it posts a ticket panel.
    serverNumbers.assign(guildId);
}

/** Servers that have posted a ticket panel, in the order they were saved. Reads only. */
function guildsWithPanel() {
    return Object.entries(load().guilds)
        .filter(([, entry]) => entry?.message?.messageId)
        .map(([guildId]) => guildId);
}

function getPanelMessage(guildId) {
    return getGuildEntry(guildId).message;
}

// Parses a user-entered color like "#D4AF37", "D4AF37",
// or "d4af37" into a Discord-friendly integer.
// Falls back to the default gold if the value is invalid.
function parseColor(input, fallback = DEFAULT_PANEL.color) {
    const clean = String(input ?? '')
        .trim()
        .replace(/^#/, '');

    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
        return parseInt(clean, 16);
    }

    const fallbackClean = String(fallback)
        .replace(/^#/, '');

    return parseInt(fallbackClean, 16);
}

module.exports = {
    DEFAULT_PANEL,
    getPanelConfig,
    setPanelConfig,
    resetPanelConfig,
    setPanelMessage,
    getPanelMessage,
    guildsWithPanel,
    parseColor
};