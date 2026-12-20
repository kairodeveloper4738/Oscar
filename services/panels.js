'use strict';

// PANELS
//
// Messages the dashboard posts into a channel and can edit later:
//   - embed posts: rules, info, announcements, with fields and link buttons
//   - role menus: buttons members press to give themselves a role
// Oscar remembers what it posted, so a change on the website edits the same message.

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    PermissionFlagsBits
} = require('discord.js');

const database = require('./database');
const roleMenus = require('./roleMenus');

const { db } = database;

const SNOWFLAKE = /^\d{17,20}$/;
const HEX = /^#?[0-9a-fA-F]{6}$/;
const HTTPS = /^https:\/\/[^\s]{3,}$/i;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const MAX_EMBEDS = 50;
const MAX_FIELDS = 10;
const MAX_LINKS = 5;
const MAX_MENU_ROLES = 20;
const MAX_MENUS = 25;
const EMBED_TOTAL = 5500;

db.exec(`
CREATE TABLE IF NOT EXISTS embed_posts(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_embed_posts_guild ON embed_posts(guild_id);

CREATE TABLE IF NOT EXISTS role_menu_designs(
    message_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    data TEXT NOT NULL
);
`);

const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

// ---------------------------------------------------------------- embeds

/** Checks an embed the dashboard sent. Returns { data } or { errors }. */
function validateEmbed(input = {}) {
    const errors = [];
    const data = {};

    const text = (name, max, label) => {
        const value = String(input[name] ?? '').trim();
        if (value.length > max) errors.push(`${label} can be at most ${max} characters.`);
        data[name] = value.slice(0, max);
    };
    const link = (name, label) => {
        const value = String(input[name] ?? '').trim();
        if (value && !HTTPS.test(value)) errors.push(`${label} must be an https link.`);
        data[name] = HTTPS.test(value) ? value : '';
    };

    text('name', 60, 'The name');
    text('content', 2000, 'The text above the embed');
    text('title', 256, 'The title');
    text('description', 4000, 'The message');
    text('author', 256, 'The author');
    link('imageUrl', 'The big picture');
    link('thumbnailUrl', 'The small picture');
    link('titleUrl', 'The title link');

    const color = String(input.color ?? '#D4AF37').trim();
    if (!HEX.test(color)) errors.push('Pick a colour like #D4AF37.');
    data.color = HEX.test(color) ? `#${color.replace('#', '').toUpperCase()}` : '#D4AF37';

    const fields = [];
    for (const field of Array.isArray(input.fields) ? input.fields : []) {
        const name = String(field?.name ?? '').trim();
        const value = String(field?.value ?? '').trim();
        if (!name && !value) continue;
        if (!name || !value) { errors.push('Each field needs a name and a value.'); break; }
        if (name.length > 256 || value.length > 1024) { errors.push('A field name can be 256 characters and its value 1024.'); break; }
        fields.push({ name, value, inline: !!field.inline });
    }
    if (fields.length > MAX_FIELDS) errors.push(`Use at most ${MAX_FIELDS} fields.`);
    data.fields = fields.slice(0, MAX_FIELDS);

    const links = [];
    for (const item of Array.isArray(input.links) ? input.links : []) {
        const label = String(item?.label ?? '').trim();
        const url = String(item?.url ?? '').trim();
        if (!label && !url) continue;
        if (!label || label.length > 80 || !HTTPS.test(url)) { errors.push('Each button needs a name (up to 80 characters) and an https link.'); break; }
        links.push({ label, url });
    }
    if (links.length > MAX_LINKS) errors.push(`Use at most ${MAX_LINKS} link buttons.`);
    data.links = links.slice(0, MAX_LINKS);

    if (!data.title && !data.description && !data.fields.length && !data.imageUrl && !data.content) errors.push('Add a title, a message, a field or a picture.');
    const total = data.title.length + data.description.length + data.author.length + data.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    if (total > EMBED_TOTAL) errors.push('The embed is too long for Discord. Shorten the text.');

    return errors.length ? { errors } : { data };
}

function embedPayload(data) {
    const embed = { color: parseInt(data.color.replace('#', ''), 16) };
    if (data.title) embed.title = data.title;
    if (data.titleUrl && data.title) embed.url = data.titleUrl;
    if (data.description) embed.description = data.description;
    if (data.author) embed.author = { name: data.author };
    if (data.thumbnailUrl) embed.thumbnail = { url: data.thumbnailUrl };
    if (data.imageUrl) embed.image = { url: data.imageUrl };
    if (data.fields.length) embed.fields = data.fields;

    const hasEmbed = Object.keys(embed).length > 1;
    const payload = { allowedMentions: { parse: ['roles', 'users', 'everyone'] } };
    if (data.content) payload.content = data.content;
    payload.embeds = hasEmbed ? [embed] : [];
    payload.components = data.links.length
        ? [new ActionRowBuilder().addComponents(data.links.map(l => new ButtonBuilder().setLabel(l.label).setStyle(ButtonStyle.Link).setURL(l.url)))]
        : [];
    return payload;
}

const rowOf = row => ({ id: row.id, channelId: row.channel_id, messageId: row.message_id, name: row.name, data: parse(row.data, {}), createdAt: row.created_at });
const listEmbeds = guildId => db.prepare('SELECT * FROM embed_posts WHERE guild_id=? ORDER BY id DESC').all(guildId).map(rowOf);

function textChannel(guild, id) {
    const channel = SNOWFLAKE.test(String(id ?? '')) ? guild.channels.cache.get(id) : null;
    return channel && TEXT.includes(channel.type) ? channel : null;
}

function canSendIn(guild, channel, embeds = true) {
    const mine = channel.permissionsFor?.(guild.members.me);
    if (!mine) return true;
    return mine.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, ...(embeds ? [PermissionFlagsBits.EmbedLinks] : [])]);
}

async function postEmbed(guild, input = {}) {
    const checked = validateEmbed(input.embed || {});
    if (checked.errors) return checked;
    const channel = textChannel(guild, input.channelId);
    if (!channel) return { errors: ['Pick a text channel from this server.'] };
    if (!canSendIn(guild, channel)) return { errors: ['Oscar needs View Channel, Send Messages and Embed Links in that channel.'] };
    if (listEmbeds(guild.id).length >= MAX_EMBEDS) return { errors: [`A server can keep up to ${MAX_EMBEDS} posted embeds. Delete an old one first.`] };

    let sent;
    try { sent = await channel.send(embedPayload(checked.data)); }
    catch { return { errors: ['Discord would not let Oscar post that. Check the channel permissions and the links.'] }; }

    const name = checked.data.name || checked.data.title || 'Embed';
    db.prepare('INSERT INTO embed_posts(guild_id, channel_id, message_id, name, data, created_at) VALUES(?,?,?,?,?,?)')
        .run(guild.id, channel.id, sent.id, name, JSON.stringify(checked.data), Date.now());
    return { posts: listEmbeds(guild.id) };
}

async function editEmbed(guild, id, input = {}) {
    const row = db.prepare('SELECT * FROM embed_posts WHERE guild_id=? AND id=?').get(guild.id, id);
    if (!row) return { errors: ['That post no longer exists.'] };
    const checked = validateEmbed(input.embed || {});
    if (checked.errors) return checked;

    const channel = guild.channels.cache.get(row.channel_id);
    const message = await channel?.messages?.fetch(row.message_id).catch(() => null);
    if (!message) return { errors: ['The message was deleted in Discord. Post it again as a new one.'] };

    try { await message.edit(embedPayload(checked.data)); }
    catch { return { errors: ['Discord would not let Oscar edit that message.'] }; }

    db.prepare('UPDATE embed_posts SET name=?, data=? WHERE id=?').run(checked.data.name || checked.data.title || row.name, JSON.stringify(checked.data), id);
    return { posts: listEmbeds(guild.id) };
}

async function deleteEmbed(guild, id, { deleteMessage = true } = {}) {
    const row = db.prepare('SELECT * FROM embed_posts WHERE guild_id=? AND id=?').get(guild.id, id);
    if (!row) return { errors: ['That post no longer exists.'] };
    if (deleteMessage) await guild.channels.cache.get(row.channel_id)?.messages?.delete(row.message_id).catch(() => {});
    db.prepare('DELETE FROM embed_posts WHERE id=?').run(id);
    return { posts: listEmbeds(guild.id) };
}

// ---------------------------------------------------------------- role menus

/** Checks a role menu. `guild` is needed to check the roles. Returns { data } or { errors }. */
function validateMenu(guild, input = {}) {
    const errors = [];
    const title = String(input.title ?? '').trim();
    const description = String(input.description ?? '').trim();
    const color = String(input.color ?? '#D4AF37').trim();
    const mode = input.mode === 'single' ? 'single' : 'toggle';

    if (!title) errors.push('Give the menu a title.');
    if (title.length > 256) errors.push('The title can be at most 256 characters.');
    if (description.length > 2000) errors.push('The text can be at most 2000 characters.');
    if (!HEX.test(color)) errors.push('Pick a colour like #D4AF37.');

    const items = [];
    const seen = new Set();
    for (const item of Array.isArray(input.items) ? input.items : []) {
        const roleId = String(item?.roleId ?? '');
        const role = guild.roles.cache.get(roleId);
        if (!role || role.id === guild.id) { errors.push('Pick roles from this server.'); break; }
        if (seen.has(roleId)) continue;
        seen.add(roleId);
        if (roleMenus.isStaffRole(role)) { errors.push(`${role.name} has staff permissions, so it cannot go in a menu.`); break; }
        if (role.managed || role.editable === false) { errors.push(`Oscar cannot give ${role.name}. Move Oscar's role above it first.`); break; }
        const label = String(item?.label ?? '').trim() || role.name;
        if (label.length > 80) { errors.push('A button name can be at most 80 characters.'); break; }
        items.push({ roleId, label, emoji: String(item?.emoji ?? '').trim().slice(0, 64) });
    }
    if (!items.length) errors.push('Add at least one role.');
    if (items.length > MAX_MENU_ROLES) errors.push(`Use at most ${MAX_MENU_ROLES} roles in one menu.`);

    return errors.length ? { errors } : {
        data: { title, description: description || (mode === 'single' ? 'Pick one role.' : 'Press a button to add or remove a role.'), color: `#${color.replace('#', '').toUpperCase()}`, mode, items: items.slice(0, MAX_MENU_ROLES) }
    };
}

function menuPayload(data) {
    const buttons = data.items.map(item => {
        const button = new ButtonBuilder().setCustomId(`oscar_rm:${item.roleId}`).setLabel(item.label).setStyle(ButtonStyle.Secondary);
        if (item.emoji) { try { button.setEmoji(item.emoji); } catch { /* an invalid emoji is left off */ } }
        return button;
    });
    const rows = [];
    for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));

    return {
        embeds: [{ title: data.title, description: data.description, color: parseInt(data.color.replace('#', ''), 16) }],
        components: rows,
        allowedMentions: { parse: [] }
    };
}

function listMenus(guild) {
    return roleMenus.listForGuild(guild.id).map(menu => {
        const design = db.prepare('SELECT data FROM role_menu_designs WHERE message_id=?').get(menu.message_id);
        const data = design ? parse(design.data, null) : null;
        const roleIds = db.prepare('SELECT role_id FROM role_menu_items WHERE message_id=?').all(menu.message_id).map(r => r.role_id);
        return {
            messageId: menu.message_id,
            channelId: menu.channel_id,
            mode: menu.mode,
            roleIds,
            editable: !!data,
            data: data || { title: '', description: '', color: '#D4AF37', mode: menu.mode, items: roleIds.map(roleId => ({ roleId, label: guild.roles.cache.get(roleId)?.name || 'Deleted role', emoji: '' })) }
        };
    });
}

async function postMenu(guild, input = {}) {
    const checked = validateMenu(guild, input.menu || {});
    if (checked.errors) return checked;
    const channel = textChannel(guild, input.channelId);
    if (!channel) return { errors: ['Pick a text channel from this server.'] };
    if (!canSendIn(guild, channel)) return { errors: ['Oscar needs View Channel, Send Messages and Embed Links in that channel.'] };
    if (roleMenus.listForGuild(guild.id).length >= MAX_MENUS) return { errors: [`A server can have up to ${MAX_MENUS} role menus.`] };

    let sent;
    try { sent = await channel.send(menuPayload(checked.data)); }
    catch { return { errors: ['Discord would not let Oscar post the menu there.'] }; }

    roleMenus.create({ guildId: guild.id, channelId: channel.id, messageId: sent.id, mode: checked.data.mode, roleIds: checked.data.items.map(i => i.roleId) });
    db.prepare('INSERT OR REPLACE INTO role_menu_designs(message_id, guild_id, data) VALUES(?,?,?)').run(sent.id, guild.id, JSON.stringify(checked.data));
    return { menus: listMenus(guild) };
}

async function editMenu(guild, messageId, input = {}) {
    const menu = roleMenus.get(String(messageId));
    if (!menu || menu.guild_id !== guild.id) return { errors: ['That menu no longer exists.'] };
    const checked = validateMenu(guild, input.menu || {});
    if (checked.errors) return checked;

    const message = await guild.channels.cache.get(menu.channel_id)?.messages?.fetch(menu.message_id).catch(() => null);
    if (!message) return { errors: ['The menu message was deleted in Discord. Delete this entry and post a new menu.'] };
    try { await message.edit(menuPayload(checked.data)); }
    catch { return { errors: ['Discord would not let Oscar edit that menu.'] }; }

    const write = db.transaction(() => {
        db.prepare('UPDATE role_menus SET mode=? WHERE message_id=?').run(checked.data.mode, menu.message_id);
        db.prepare('DELETE FROM role_menu_items WHERE message_id=?').run(menu.message_id);
        const insert = db.prepare('INSERT INTO role_menu_items(message_id, role_id) VALUES(?,?)');
        for (const item of checked.data.items) insert.run(menu.message_id, item.roleId);
        db.prepare('INSERT OR REPLACE INTO role_menu_designs(message_id, guild_id, data) VALUES(?,?,?)').run(menu.message_id, guild.id, JSON.stringify(checked.data));
    });
    write();
    return { menus: listMenus(guild) };
}

async function deleteMenu(guild, messageId) {
    const menu = roleMenus.get(String(messageId));
    if (!menu || menu.guild_id !== guild.id) return { errors: ['That menu no longer exists.'] };
    await guild.channels.cache.get(menu.channel_id)?.messages?.delete(menu.message_id).catch(() => {});
    roleMenus.remove(menu.message_id);
    db.prepare('DELETE FROM role_menu_designs WHERE message_id=?').run(menu.message_id);
    return { menus: listMenus(guild) };
}

module.exports = {
    MAX_EMBEDS, MAX_FIELDS, MAX_LINKS, MAX_MENU_ROLES, MAX_MENUS,
    validateEmbed, embedPayload, listEmbeds, postEmbed, editEmbed, deleteEmbed,
    validateMenu, menuPayload, listMenus, postMenu, editMenu, deleteMenu
};
