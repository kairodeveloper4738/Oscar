'use strict';

const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const database = require('./database');

// Roles that carry staff powers can never be handed out by a menu.
const BLOCKED = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.MentionEveryone
];

const isStaffRole = role => BLOCKED.some(flag => role.permissions.has(flag));

function db() {
    return database.db;
}

function create({ guildId, channelId, messageId, mode, roleIds }) {
    db().prepare('INSERT INTO role_menus (message_id, guild_id, channel_id, mode) VALUES (?, ?, ?, ?)')
        .run(messageId, guildId, channelId, mode);
    const insert = db().prepare('INSERT INTO role_menu_items (message_id, role_id) VALUES (?, ?)');
    for (const id of roleIds) insert.run(messageId, id);
}

function get(messageId) {
    const menu = db().prepare('SELECT * FROM role_menus WHERE message_id = ?').get(messageId);
    if (!menu) return null;
    menu.roleIds = db().prepare('SELECT role_id FROM role_menu_items WHERE message_id = ?').all(messageId).map(r => r.role_id);
    return menu;
}

function listForGuild(guildId) {
    return db().prepare('SELECT * FROM role_menus WHERE guild_id = ?').all(guildId);
}

function remove(messageId) {
    db().prepare('DELETE FROM role_menu_items WHERE message_id = ?').run(messageId);
    return db().prepare('DELETE FROM role_menus WHERE message_id = ?').run(messageId).changes > 0;
}

async function handleButton(interaction) {
    const roleId = interaction.customId.split(':')[1];
    const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    const menu = get(interaction.message.id);
    if (!menu || !menu.roleIds.includes(roleId)) return reply('This menu is no longer active.');

    const role = interaction.guild.roles.cache.get(roleId);
    if (!role) return reply('That role no longer exists.');
    if (isStaffRole(role) || !role.editable) return reply('I cannot give that role right now.');

    const member = interaction.member;
    if (member.roles.cache.has(roleId)) {
        await member.roles.remove(role, 'Role menu');
        return reply(`Removed ${role.name}.`);
    }

    if (menu.mode === 'single') {
        const others = menu.roleIds.filter(id => id !== roleId && member.roles.cache.has(id));
        if (others.length) await member.roles.remove(others, 'Role menu (single choice)');
    }

    await member.roles.add(role, 'Role menu');
    return reply(`You now have ${role.name}.`);
}

module.exports = { isStaffRole, create, get, listForGuild, remove, handleButton };
