'use strict';

// Everything about tickets that a server can change, stored per server.
// The dashboard writes it, the ticket system reads it. Nothing here comes from
// environment variables, so every server that uses Oscar has its own setup.

const fs = require('fs');
const path = require('path');
const { ChannelType } = require('discord.js');

const app = require('../config/app');
const database = require('./database');
const serverNumbers = require('./serverNumbers');

const { db } = database;

const MAX_TYPES = 25;          // one select menu holds 25 options
const MAX_QUESTIONS = 5;       // one Discord modal holds 5 inputs
const SNOWFLAKE = /^\d{17,20}$/;
const HEX = /^#?[0-9a-fA-F]{6}$/;

db.exec(`
CREATE TABLE IF NOT EXISTS ticket_settings(
    guild_id TEXT PRIMARY KEY,
    category_id TEXT,
    log_channel_id TEXT,
    transcript_channel_id TEXT,
    max_open INTEGER NOT NULL DEFAULT 1,
    panel_style TEXT NOT NULL DEFAULT 'button',
    panel_title TEXT,
    panel_description TEXT,
    panel_color TEXT,
    panel_image TEXT,
    panel_thumbnail TEXT,
    panel_button_label TEXT,
    panel_channel_id TEXT,
    panel_message_id TEXT,
    welcome_message TEXT,
    guidelines TEXT,
    seeded INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ticket_types(
    guild_id TEXT NOT NULL,
    key TEXT NOT NULL,
    label TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tag TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#5865F2',
    category_id TEXT,
    staff_role_ids TEXT NOT NULL DEFAULT '',
    questions TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(guild_id, key)
);
CREATE TABLE IF NOT EXISTS ticket_env_import(
    guild_id TEXT PRIMARY KEY
);
`);

// More ways to style the panel and the first message in a ticket. Every column is
// optional, so servers that never set them look exactly as before.
{
    const have = new Set(db.prepare('PRAGMA table_info(ticket_settings)').all().map(c => c.name));
    for (const name of ['panel_button_style', 'panel_button_emoji', 'panel_placeholder', 'welcome_title', 'welcome_image']) {
        if (!have.has(name)) db.exec(`ALTER TABLE ticket_settings ADD COLUMN ${name} TEXT`);
    }
}

const DEFAULTS = Object.freeze({
    panel_style: 'button',
    panel_title: '{server} Support Panel',
    panel_description:
        'Have a question or need assistance? The {server} support team is here to help.\n\n' +
        'Click the button below to open a ticket and let us know what you need.\n\n' +
        'We’ll get back to you as soon as possible.',
    panel_color: '#D4AF37',
    panel_button_label: 'Open a Ticket',
    panel_button_style: 'primary',
    panel_placeholder: 'Select a support category',
    welcome_title: '{server} Support',
    welcome_message: 'Thanks for contacting the {server} support team. Please describe the issue clearly and provide any relevant information.',
    guidelines:
        '• Please stay on-topic.\n' +
        '• Do not spam staff - someone will be with you shortly.\n' +
        '• Upload screenshots or videos when useful.\n' +
        '• Never send passwords or sensitive information.'
});

const DEFAULT_TYPES = [
    {
        key: 'general_support', label: 'General Support', description: 'Questions, assistance, and general help.', tag: 'GS', color: '#5865F2',
        questions: [
            { id: 'subject', label: 'What do you need help with?', style: 'short', required: true },
            { id: 'details', label: 'Give us the full picture', style: 'paragraph', required: true }
        ]
    },
    {
        key: 'bug_report', label: 'Bug Report', description: 'Report a bug or technical issue.', tag: 'BR', color: '#EB459E',
        questions: [
            { id: 'summary', label: 'Short summary of the bug', style: 'short', required: true },
            { id: 'details', label: 'Steps to reproduce / more detail', style: 'paragraph', required: true }
        ]
    },
    {
        key: 'member_report', label: 'Member Report', description: 'Report a member for rule violations.', tag: 'MR', color: '#ED4245',
        questions: [
            { id: 'reported_member', label: 'Member being reported (name or ID)', style: 'short', required: true },
            { id: 'details', label: 'What happened?', style: 'paragraph', required: true }
        ]
    },
    {
        key: 'appeal', label: 'Appeal', description: 'Appeal a moderation action.', tag: 'AP', color: '#F59E0B',
        questions: [
            { id: 'action', label: 'What are you appealing?', style: 'short', required: true },
            { id: 'reason', label: 'Why should it be reviewed?', style: 'paragraph', required: true }
        ]
    },
    {
        key: 'other_inquiries', label: 'Other Inquiries', description: 'Anything that does not fit another category.', tag: 'OI', color: '#99AAB5',
        questions: [
            { id: 'subject', label: 'Subject', style: 'short', required: true },
            { id: 'details', label: 'Tell us what you need', style: 'paragraph', required: true }
        ]
    }
];

// Servers that already ran tickets before the dashboard keep the categories their
// members were used to, so the panel does not change under them.
const LEGACY_TYPES = [
    { key: 'general_support', label: 'General Support', description: 'Questions, assistance, and general help.', tag: 'GS', color: '#5865F2',
        questions: [{ id: 'subject', label: 'What do you need help with?', style: 'short', required: true }, { id: 'details', label: 'Give us the full picture', style: 'paragraph', required: true }] },
    { key: 'bug_report', label: 'Bug Report', description: 'Report a bug or technical issue.', tag: 'BR', color: '#EB459E',
        questions: [{ id: 'summary', label: 'Short summary of the bug', style: 'short', required: true }, { id: 'details', label: 'Steps to reproduce / more detail', style: 'paragraph', required: true }] },
    { key: 'player_report', label: 'Player Report', description: 'Report a member for rule violations.', tag: 'PR', color: '#ED4245',
        questions: [{ id: 'reported_member', label: 'Member being reported (name or ID)', style: 'short', required: true }, { id: 'details', label: 'What happened?', style: 'paragraph', required: true }] },
    { key: 'appeal', label: 'Appeal', description: 'Appeal a moderation action.', tag: 'AP', color: '#F59E0B',
        questions: [{ id: 'action', label: 'What are you appealing?', style: 'short', required: true }, { id: 'reason', label: 'Why should it be reviewed?', style: 'paragraph', required: true }] },
    { key: 'media_content_creator', label: 'Media & Content Creator', description: 'Creator applications and partnership inquiries.', tag: 'MCC', color: '#57F287',
        questions: [{ id: 'channel', label: 'Link to your channel or profile', style: 'short', required: true }, { id: 'details', label: 'Tell us what you have in mind', style: 'paragraph', required: true }] },
    { key: 'store_purchases', label: 'Store & Purchases', description: 'Help with purchases and the store.', tag: 'SP', color: '#3BA55D',
        questions: [{ id: 'order', label: 'Order or transaction ID', style: 'short', required: false }, { id: 'details', label: 'What went wrong?', style: 'paragraph', required: true }] },
    { key: 'other_inquiries', label: 'Other Inquiries', description: 'Anything that does not fit another category.', tag: 'OI', color: '#99AAB5',
        questions: [{ id: 'subject', label: 'Subject', style: 'short', required: true }, { id: 'details', label: 'Tell us what you need', style: 'paragraph', required: true }] }
];

const SETTING_FIELDS = [
    'category_id', 'log_channel_id', 'transcript_channel_id', 'max_open', 'panel_style', 'panel_title',
    'panel_description', 'panel_color', 'panel_image', 'panel_thumbnail', 'panel_button_label',
    'welcome_message', 'guidelines', 'panel_button_style', 'panel_button_emoji', 'panel_placeholder',
    'welcome_title', 'welcome_image'
];

const BUTTON_STYLES = ['primary', 'secondary', 'success', 'danger'];
// A normal emoji, or a custom one written like <:name:123456789012345678>.
const EMOJI = /^(<a?:\w{2,32}:\d{17,20}>|\p{Extended_Pictographic}[\p{Extended_Pictographic}\uFE0F\u200D]*)$/u;

// SETTINGS

const insertSettings = db.prepare('INSERT OR IGNORE INTO ticket_settings(guild_id) VALUES(?)');
const selectSettings = db.prepare('SELECT * FROM ticket_settings WHERE guild_id=?');

function rawSettings(guildId) {
    insertSettings.run(guildId);
    return selectSettings.get(guildId);
}

/** Settings with the defaults filled in. `null` in the database means "use the default". */
function getSettings(guildId) {
    seedDefaults(guildId);
    const row = { ...rawSettings(guildId) };
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (row[key] === null || row[key] === undefined) row[key] = value;
    }
    row.max_open = Math.min(Math.max(Number(row.max_open) || 1, 1), 25);
    return row;
}

function validUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch { return false; }
}

function cleanText(value, max) {
    return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

/** Checks one dashboard field. Returns { value } or { error }. A blank value means "reset to default". */
function validateSetting(key, raw) {
    const text = String(raw ?? '').trim();
    switch (key) {
        case 'category_id':
        case 'log_channel_id':
        case 'transcript_channel_id':
            if (!text) return { value: null };
            return SNOWFLAKE.test(text) ? { value: text } : { error: 'Pick a channel from the list.' };
        case 'max_open': {
            const n = Number(text);
            return Number.isInteger(n) && n >= 1 && n <= 25 ? { value: n } : { error: 'Open tickets per member must be between 1 and 25.' };
        }
        case 'panel_style':
            return ['button', 'menu'].includes(text) ? { value: text } : { error: 'Panel style must be button or menu.' };
        case 'panel_color':
            if (!text) return { value: null };
            return HEX.test(text) ? { value: `#${text.replace('#', '').toUpperCase()}` } : { error: 'Colour must look like #D4AF37.' };
        case 'panel_image':
        case 'panel_thumbnail':
            if (!text) return { value: null };
            return validUrl(text) && text.length <= 500 ? { value: text } : { error: 'Images need a full link starting with https://.' };
        case 'panel_title': return { value: text ? cleanText(text, 256) : null };
        case 'panel_button_label': return { value: text ? cleanText(text, 80) : null };
        case 'panel_description': return { value: text ? cleanText(raw, 2000) : null };
        case 'welcome_message': return { value: text ? cleanText(raw, 1500) : null };
        case 'welcome_title': return { value: text ? cleanText(text, 256) : null };
        case 'panel_placeholder': return { value: text ? cleanText(text, 150) : null };
        case 'panel_button_style':
            if (!text) return { value: null };
            return BUTTON_STYLES.includes(text) ? { value: text } : { error: 'Pick a button colour from the list.' };
        case 'panel_button_emoji':
            if (!text) return { value: null };
            return EMOJI.test(text) ? { value: text } : { error: 'Use one emoji, or leave it empty.' };
        case 'welcome_image':
            if (!text) return { value: null };
            return validUrl(text) && text.length <= 500 ? { value: text } : { error: 'Images need a full link starting with https://.' };
        case 'guidelines': return { value: cleanText(raw, 1500) };
        default: return { error: 'Unknown setting.' };
    }
}

/** Applies a patch of dashboard fields. Returns { settings } or { errors }. Nothing is written if any field is invalid. */
function updateSettings(guildId, patch = {}) {
    seedDefaults(guildId);
    const updates = [];
    const errors = [];
    for (const key of SETTING_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
        const result = validateSetting(key, patch[key]);
        if (result.error) errors.push(`${key}: ${result.error}`); else updates.push([key, result.value]);
    }
    if (errors.length) return { errors };
    rawSettings(guildId);
    for (const [key, value] of updates) {
        db.prepare(`UPDATE ticket_settings SET ${key}=? WHERE guild_id=?`).run(value, guildId);
    }
    return { settings: getSettings(guildId) };
}

function setPanelMessage(guildId, channelId, messageId) {
    seedDefaults(guildId);
    db.prepare('UPDATE ticket_settings SET panel_channel_id=?, panel_message_id=? WHERE guild_id=?').run(channelId, messageId, guildId);
    // A server gets its number the first time it posts a ticket panel.
    serverNumbers.assign(guildId);
}

/** Servers that have posted a ticket panel, from the dashboard or the old panel file. */
function guildsWithPanel() {
    const own = db.prepare("SELECT guild_id FROM ticket_settings WHERE panel_message_id IS NOT NULL AND panel_message_id<>''").all().map(r => r.guild_id);
    const old = Object.entries(legacyPanels()).filter(([, entry]) => entry?.message?.messageId).map(([id]) => id);
    return [...new Set([...own, ...old])];
}

/**
 * Settings that used to be environment variables belong to one server. This copies
 * them into the server that has the channel, category or roles, once, and only
 * where the server has not chosen something itself. Returns how many were copied.
 */
function importLegacyEnvironment(client, env = process.env) {
    const done = db.prepare('SELECT 1 FROM ticket_env_import WHERE guild_id=?');
    const mark = db.prepare('INSERT OR IGNORE INTO ticket_env_import(guild_id) VALUES(?)');
    const ids = value => String(value || '').split(/[\s,]+/).filter(id => SNOWFLAKE.test(id));
    let count = 0;

    for (const guild of client.guilds.cache.values()) {
        if (done.get(guild.id)) continue;
        const settings = getSettings(guild.id);
        const patch = {};
        const category = guild.channels.cache.get(env.TICKET_CATEGORY_ID);
        if (!settings.category_id && category?.type === ChannelType.GuildCategory) patch.category_id = category.id;
        if (!settings.log_channel_id && guild.channels.cache.has(env.TICKET_LOG_CHANNEL_ID)) patch.log_channel_id = env.TICKET_LOG_CHANNEL_ID;
        if (!settings.transcript_channel_id && guild.channels.cache.has(env.TICKET_TRANSCRIPT_CHANNEL_ID)) patch.transcript_channel_id = env.TICKET_TRANSCRIPT_CHANNEL_ID;
        const openLimit = Number(env.MAX_OPEN_TICKETS);
        if (settings.max_open === 1 && Number.isInteger(openLimit) && openLimit > 1) patch.max_open = openLimit;
        if (Object.keys(patch).length && !updateSettings(guild.id, patch).errors) count += Object.keys(patch).length;

        const config = database.guild(guild.id);
        if (!config.log_channel_id && guild.channels.cache.has(env.LOG_CHANNEL_ID)) {
            database.setGuild(guild.id, 'log_channel_id', env.LOG_CHANNEL_ID);
            count += 1;
        }
        if (!database.getTicketStaffRoleIds(guild.id).length) {
            const roles = [...new Set([...ids(env.TICKET_STAFF_ROLE_IDS), ...(env.TICKET_STAFF_ROLE_IDS ? [] : [...ids(env.STAFF_ROLE_IDS), ...ids(env.MODERATOR_ROLE_IDS)])])]
                .filter(id => guild.roles.cache.has(id));
            if (roles.length) {
                database.setTicketStaffRoleIds(guild.id, roles);
                count += 1;
            }
        }
        mark.run(guild.id);
    }
    return count;
}

// PLACEHOLDERS

function fill(text, context = {}) {
    return String(text ?? '')
        .replace(/\{(server|guild)\}/gi, context.server ?? 'this server')
        .replace(/\{user\}/gi, context.user ?? '')
        .replace(/\{category\}/gi, context.category ?? '');
}

// TYPES

function slug(value) {
    return String(value ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

/** "General Support" -> GS, "Media & Content Creator" -> MCC, "Appeal" -> AP. */
function makeTag(label, taken = new Set()) {
    const words = String(label ?? '').split(/[^A-Za-z0-9]+/).filter(Boolean).filter(w => w.toLowerCase() !== 'and');
    let tag = words.length > 1 ? words.map(w => w[0]).join('') : (words[0] || 'T').slice(0, 2);
    tag = tag.toUpperCase().slice(0, 4);
    let candidate = tag;
    let n = 2;
    while (taken.has(candidate)) candidate = `${tag.slice(0, 3)}${n++}`;
    return candidate;
}

function normalizeQuestions(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const out = [];
    for (const item of list.slice(0, MAX_QUESTIONS)) {
        const label = cleanText(item?.label, 45);
        if (!label) continue;
        let id = slug(item?.id || label) || `question_${out.length + 1}`;
        while (seen.has(id)) id = `${id}_${out.length + 1}`;
        seen.add(id);
        out.push({
            id: id.slice(0, 40),
            label,
            style: item?.style === 'paragraph' ? 'paragraph' : 'short',
            required: item?.required !== false
        });
    }
    return out;
}

function rowToType(row) {
    let questions = [];
    try { questions = JSON.parse(row.questions || '[]'); } catch { questions = []; }
    return {
        key: row.key,
        label: row.label,
        description: row.description || '',
        tag: row.tag,
        color: row.color,
        categoryId: row.category_id || null,
        staffRoleIds: String(row.staff_role_ids || '').split(',').filter(Boolean),
        questions,
        enabled: !!row.enabled,
        position: row.position
    };
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(path.join(app.paths.data, file), 'utf8')); } catch { return null; }
}

/** Panels posted before the dashboard existed, from the old panel file. */
function legacyPanels() {
    return readJson('panelConfig.json')?.guilds || {};
}

function hadTicketsBefore(guildId) {
    return Object.values(readJson('tickets.json')?.tickets || {}).some(t => t.guildId === guildId);
}

/** Copies what a server set up with the old commands into the dashboard settings. */
function importLegacySettings(guildId, legacyPanel) {
    const panel = legacyPanel?.panel || {};
    const fields = {};
    if (panel.title && panel.title !== 'Oscar Support Panel' && panel.title !== DEFAULTS.panel_title) fields.panel_title = panel.title;
    if (panel.description && panel.description !== DEFAULTS.panel_description) fields.panel_description = panel.description;
    if (panel.color && panel.color.toUpperCase() !== DEFAULTS.panel_color) fields.panel_color = panel.color;
    if (panel.buttonLabel && panel.buttonLabel !== DEFAULTS.panel_button_label) fields.panel_button_label = panel.buttonLabel;
    for (const [key, value] of Object.entries(fields)) {
        const checked = validateSetting(key, value);
        if (!checked.error) db.prepare(`UPDATE ticket_settings SET ${key}=? WHERE guild_id=?`).run(checked.value, guildId);
    }
    if (legacyPanel?.message?.messageId) {
        db.prepare('UPDATE ticket_settings SET panel_channel_id=?, panel_message_id=? WHERE guild_id=?')
            .run(legacyPanel.message.channelId || null, legacyPanel.message.messageId, guildId);
    }

    // The category and code chosen per ticket type with the old /serverconfig command.
    let rows = [];
    try { rows = db.prepare('SELECT type, category_id, code FROM ticket_type_settings WHERE guild_id=?').all(guildId); } catch { rows = []; }
    for (const row of rows) {
        if (row.type === 'default') {
            if (row.category_id) db.prepare('UPDATE ticket_settings SET category_id=? WHERE guild_id=?').run(row.category_id, guildId);
            continue;
        }
        const code = /^[A-Za-z0-9]{2,4}$/.test(row.code || '') ? row.code.toUpperCase() : null;
        const clash = code && db.prepare('SELECT 1 FROM ticket_types WHERE guild_id=? AND tag=? AND key<>?').get(guildId, code, row.type);
        db.prepare('UPDATE ticket_types SET category_id=COALESCE(?,category_id), tag=? WHERE guild_id=? AND key=?')
            .run(row.category_id || null, code && !clash ? code : db.prepare('SELECT tag FROM ticket_types WHERE guild_id=? AND key=?').get(guildId, row.type)?.tag ?? 'T', guildId, row.type);
    }
}

function seedDefaults(guildId) {
    const settings = rawSettings(guildId);
    if (settings.seeded) return;
    const legacyPanel = legacyPanels()[guildId] || null;
    const list = legacyPanel?.message || hadTicketsBefore(guildId) ? LEGACY_TYPES : DEFAULT_TYPES;
    const insert = db.prepare(`INSERT OR IGNORE INTO ticket_types(guild_id,key,label,description,tag,color,questions,position) VALUES(?,?,?,?,?,?,?,?)`);
    db.transaction(() => {
        list.forEach((t, i) => insert.run(guildId, t.key, t.label, t.description, t.tag, t.color, JSON.stringify(t.questions), i));
        db.prepare('UPDATE ticket_settings SET seeded=1 WHERE guild_id=?').run(guildId);
        importLegacySettings(guildId, legacyPanel);
    })();
}

function listTypes(guildId, { enabledOnly = false } = {}) {
    seedDefaults(guildId);
    const rows = db.prepare('SELECT * FROM ticket_types WHERE guild_id=? ORDER BY position, rowid').all(guildId);
    return rows.map(rowToType).filter(t => !enabledOnly || t.enabled);
}

function getType(guildId, key) {
    if (!key) return null;
    seedDefaults(guildId);
    const row = db.prepare('SELECT * FROM ticket_types WHERE guild_id=? AND key=?').get(guildId, key);
    return row ? rowToType(row) : null;
}

/** Validates one type from the dashboard. */
function normalizeType(raw, taken = new Set()) {
    const label = cleanText(raw?.label, 80);
    if (!label) return { error: 'Every category needs a name.' };
    const description = cleanText(raw?.description, 100);
    const colorText = String(raw?.color ?? '').trim();
    if (colorText && !HEX.test(colorText)) return { error: `${label}: colour must look like #5865F2.` };
    let tag = String(raw?.tag ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (!tag) tag = makeTag(label, taken);
    const categoryId = String(raw?.categoryId ?? '').trim();
    if (categoryId && !SNOWFLAKE.test(categoryId)) return { error: `${label}: pick a Discord category from the list.` };
    const roles = (Array.isArray(raw?.staffRoleIds) ? raw.staffRoleIds : []).map(String).filter(id => SNOWFLAKE.test(id));
    return {
        value: {
            key: raw?.key ? slug(raw.key) : '',
            label,
            description,
            tag,
            color: colorText ? `#${colorText.replace('#', '').toUpperCase()}` : '#5865F2',
            categoryId: categoryId || null,
            staffRoleIds: [...new Set(roles)].slice(0, 20),
            questions: normalizeQuestions(raw?.questions),
            enabled: raw?.enabled !== false
        }
    };
}

/**
 * Replaces the whole list of categories with what the dashboard sent.
 * Existing keys keep their numbering; categories left out of the list are removed.
 */
function saveTypes(guildId, rawTypes) {
    if (!Array.isArray(rawTypes)) return { errors: ['Send a list of categories.'] };
    if (rawTypes.length > MAX_TYPES) return { errors: [`A server can have at most ${MAX_TYPES} ticket categories.`] };
    seedDefaults(guildId);
    const keys = new Set();
    const tags = new Set();
    const prepared = [];
    const errors = [];
    for (const raw of rawTypes) {
        const result = normalizeType(raw, tags);
        if (result.error) { errors.push(result.error); continue; }
        const type = result.value;
        if (tags.has(type.tag)) { errors.push(`${type.label}: the short code ${type.tag} is already used by another category.`); continue; }
        tags.add(type.tag);
        let key = type.key || slug(type.label) || 'category';
        const base = key;
        let n = 2;
        while (keys.has(key)) key = `${base}_${n++}`;
        keys.add(key);
        prepared.push({ ...type, key });
    }
    if (errors.length) return { errors };

    const upsert = db.prepare(`INSERT INTO ticket_types(guild_id,key,label,description,tag,color,category_id,staff_role_ids,questions,enabled,position)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(guild_id,key) DO UPDATE SET label=excluded.label, description=excluded.description, tag=excluded.tag, color=excluded.color,
        category_id=excluded.category_id, staff_role_ids=excluded.staff_role_ids, questions=excluded.questions, enabled=excluded.enabled, position=excluded.position`);
    db.transaction(() => {
        db.prepare('DELETE FROM ticket_types WHERE guild_id=?').run(guildId);
        prepared.forEach((t, i) => upsert.run(guildId, t.key, t.label, t.description, t.tag, t.color, t.categoryId, t.staffRoleIds.join(','),
            JSON.stringify(t.questions), t.enabled ? 1 : 0, i));
    })();
    return { types: listTypes(guildId) };
}

function resetTypes(guildId) {
    rawSettings(guildId);
    db.prepare('DELETE FROM ticket_types WHERE guild_id=?').run(guildId);
    db.prepare('UPDATE ticket_settings SET seeded=0 WHERE guild_id=?').run(guildId);
    return listTypes(guildId);
}

// Ticket numbers and names live in utils/ticketSystem.js (counters) and
// utils/ticketNaming.js (the ID format): username-<total><code><count>S<server>.

module.exports = {
    BUTTON_STYLES,
    MAX_TYPES, MAX_QUESTIONS, DEFAULTS, DEFAULT_TYPES,
    getSettings, updateSettings, validateSetting, setPanelMessage, guildsWithPanel, importLegacyEnvironment, fill, LEGACY_TYPES,
    listTypes, getType, saveTypes, resetTypes, normalizeType, makeTag, slug
};
