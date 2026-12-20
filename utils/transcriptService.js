'use strict';

const { AttachmentBuilder } = require('discord.js');
const { createZip } = require('./zip');

function escapeHtml(value = '') {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

function formatDate(timestamp) {
    return new Date(timestamp).toLocaleString('en-US', {
        year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
}

function formatDay(timestamp) {
    return new Date(timestamp).toLocaleDateString('en-US', {
        year: 'numeric', month: 'long', day: 'numeric'
    });
}

function formatDuration(start, end) {
    const ms = Math.max(0, new Date(end).getTime() - new Date(start).getTime());
    const totalSeconds = Math.floor(ms / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours) parts.push(`${hours}h`);
    if (minutes) parts.push(`${minutes}m`);
    if (!parts.length || seconds) parts.push(`${seconds}s`);
    return parts.join(' ');
}

function safeUrl(url) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    } catch {}
    return '#';
}

function hexColor(color) {
    return color != null ? `#${Number(color).toString(16).padStart(6, '0')}` : null;
}

// MENTION RESOLUTION
// Raw Discord content stores mentions as <@id>, <@!id>, <@&roleId>,
// and <#channelId>. Once posted to a static HTML file those are just
// meaningless numbers, so we resolve them up front into real
// "@Display Name" / "#channel-name" pills, the same way Discord itself
// renders them in the live chat.

const MENTION_PATTERN = /<@!?(\d+)>|<@&(\d+)>|<#(\d+)>/g;

function collectMentionIds(messages) {
    const userIds = new Set();
    const roleIds = new Set();
    const channelIds = new Set();

    const scan = text => {
        if (!text) return;
        let match;
        MENTION_PATTERN.lastIndex = 0;
        while ((match = MENTION_PATTERN.exec(String(text)))) {
            if (match[1]) userIds.add(match[1]);
            else if (match[2]) roleIds.add(match[2]);
            else if (match[3]) channelIds.add(match[3]);
        }
    };

    for (const message of messages) {
        scan(message.content);
        for (const embed of message.embeds) {
            scan(embed.description);
            for (const field of embed.fields || []) {
                scan(field.name);
                scan(field.value);
            }
        }
    }

    return { userIds, roleIds, channelIds };
}

async function buildMentionMaps(guild, messages, ticket) {
    const userMap = new Map();
    const roleMap = new Map();
    const channelMap = new Map();

    if (!guild) return { userMap, roleMap, channelMap };

    const { userIds, roleIds, channelIds } = collectMentionIds(messages);
    // Always try to resolve the ticket owner/claimer too, even if a given
    // transcript happens to have no message that mentions them by name.
    if (ticket?.userId) userIds.add(ticket.userId);
    if (ticket?.claimedById) userIds.add(ticket.claimedById);

    if (userIds.size) {
        try {
            const fetched = await guild.members.fetch({ user: [...userIds] });
            for (const member of fetched.values()) {
                userMap.set(member.id, member.displayName || member.user.username);
            }
        } catch {
            // Best effort - members who've left the server simply fall back
            // to showing "Unknown User" below instead of crashing the export.
        }
    }

    for (const id of roleIds) {
        const role = guild.roles.cache.get(id);
        if (role) roleMap.set(id, role.name);
    }

    for (const id of channelIds) {
        const ch = guild.channels.cache.get(id);
        if (ch) channelMap.set(id, ch.name);
    }

    return { userMap, roleMap, channelMap };
}

// Renders message/embed text the way Discord actually displays it:
// mentions become highlighted pills instead of raw <@id> syntax.
function renderContent(text, maps) {
    if (!text) return '';
    const { userMap, roleMap, channelMap } = maps || {};
    const escaped = escapeHtml(text);

    return escaped.replace(/&lt;@!?(\d+)&gt;|&lt;@&amp;(\d+)&gt;|&lt;#(\d+)&gt;/g, (full, userId, roleId, channelId) => {
        if (userId) {
            const name = userMap?.get(userId) || 'Unknown User';
            return `<span class="mention">@${escapeHtml(name)}</span>`;
        }
        if (roleId) {
            const name = roleMap?.get(roleId) || 'unknown-role';
            return `<span class="mention mention-role">@${escapeHtml(name)}</span>`;
        }
        if (channelId) {
            const name = channelMap?.get(channelId) || 'unknown-channel';
            return `<span class="mention mention-channel">#${escapeHtml(name)}</span>`;
        }
        return full;
    }).replace(/\n/g, '<br>');
}

// Discord.js ButtonStyle: 1 Primary, 2 Secondary, 3 Success, 4 Danger, 5 Link.
const BUTTON_STYLE_CLASS = { 1: 'btn-primary', 2: 'btn-secondary', 3: 'btn-success', 4: 'btn-danger', 5: 'btn-link' };

function componentsToRecord(rows) {
    return (rows || []).map(row => ({
        components: (row.components || []).map(c => ({
            type: c.type,
            style: c.style || 2,
            label: c.label || '',
            disabled: !!c.disabled,
            isSelect: typeof c.placeholder === 'string',
            placeholder: c.placeholder || null,
            options: (c.options || []).map(o => ({ label: o.label, default: !!o.default }))
        }))
    }));
}

function messageToRecord(message) {
    const attachments = [...message.attachments.values()].map(file => ({
        name: file.name || 'attachment',
        url: file.url,
        proxyUrl: file.proxyURL || null,
        contentType: file.contentType || null,
        size: file.size || 0,
        width: file.width || null,
        height: file.height || null
    }));

    const embeds = message.embeds.map(embed => ({
        title: embed.title || null,
        description: embed.description || null,
        url: embed.url || null,
        color: embed.color ?? null,
        author: embed.author ? { name: embed.author.name || null, url: embed.author.url || null } : null,
        footer: embed.footer?.text || null,
        timestamp: embed.timestamp || null,
        fields: (embed.fields || []).map(field => ({ name: field.name, value: field.value, inline: !!field.inline }))
    }));

    const reactions = [...message.reactions.cache.values()].map(reaction => ({
        emoji: reaction.emoji.name || reaction.emoji.id || 'emoji',
        count: reaction.count || 0,
        me: !!reaction.me
    }));

    return {
        id: message.id,
        author: {
            id: message.author?.id || 'unknown',
            username: message.author?.username || 'Unknown User',
            displayName: message.member?.displayName || message.author?.globalName || message.author?.username || 'Unknown User',
            tag: message.author?.tag || message.author?.username || 'Unknown User',
            bot: !!message.author?.bot,
            avatar: message.author?.displayAvatarURL({ extension: 'png', size: 128 }) || null
        },
        createdAt: new Date(message.createdTimestamp).toISOString(),
        editedAt: message.editedTimestamp ? new Date(message.editedTimestamp).toISOString() : null,
        content: message.content || '',
        type: message.type,
        system: !!message.system,
        pinned: !!message.pinned,
        reference: message.reference?.messageId ? {
            messageId: message.reference.messageId,
            channelId: message.reference.channelId || null,
            guildId: message.reference.guildId || null
        } : null,
        attachments,
        embeds,
        reactions,
        components: componentsToRecord(message.components),
        stickers: [...message.stickers.values()].map(sticker => ({ id: sticker.id, name: sticker.name, format: sticker.format }))
    };
}

async function collectMessages(channel) {
    const all = [];
    let before;

    while (true) {
        const batch = await channel.messages.fetch({
            limit: 100,
            ...(before ? { before } : {})
        });
        if (!batch.size) break;
        all.push(...batch.values());
        before = batch.last().id;
        if (batch.size < 100) break;
    }

    all.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    return all.map(messageToRecord);
}

function renderComponents(rows) {
    if (!rows?.length) return '';
    const rowsHtml = rows.map(row => {
        const parts = row.components.map(c => {
            if (c.isSelect) {
                const selected = c.options.find(o => o.default)?.label || c.placeholder || 'Select...';
                return `<div class="dc-btn dc-select"><span>${escapeHtml(selected)}</span><span class="dc-select-caret">▾</span></div>`;
            }
            const cls = BUTTON_STYLE_CLASS[c.style] || 'btn-secondary';
            return `<div class="dc-btn ${cls}${c.disabled ? ' dc-btn-disabled' : ''}">${escapeHtml(c.label)}</div>`;
        }).join('');
        return `<div class="dc-component-row">${parts}</div>`;
    }).join('');
    return `<div class="dc-components">${rowsHtml}</div>`;
}

function renderEmbed(embed, maps) {
    const color = hexColor(embed.color) || 'var(--dc-brand)';
    return `<div class="dc-embed" style="border-left-color:${color}">
        ${embed.author?.name ? `<div class="dc-embed-author">${escapeHtml(embed.author.name)}</div>` : ''}
        ${embed.title ? `<div class="dc-embed-title">${embed.url ? `<a href="${escapeHtml(safeUrl(embed.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(embed.title)}</a>` : escapeHtml(embed.title)}</div>` : ''}
        ${embed.description ? `<div class="dc-embed-desc">${renderContent(embed.description, maps)}</div>` : ''}
        ${embed.fields?.length ? `<div class="dc-embed-fields">${embed.fields.map(field => `<div class="dc-embed-field ${field.inline ? 'inline' : ''}"><div class="dc-embed-field-name">${renderContent(field.name, maps)}</div><div class="dc-embed-field-value">${renderContent(field.value, maps)}</div></div>`).join('')}</div>` : ''}
        ${embed.footer ? `<div class="dc-embed-footer">${escapeHtml(embed.footer)}</div>` : ''}
    </div>`;
}

function renderMessage(message, maps, showDayDivider) {
    const avatar = message.author.avatar
        ? `<img class="dc-avatar" src="${escapeHtml(safeUrl(message.author.avatar))}" alt="">`
        : `<div class="dc-avatar dc-avatar-fallback">${escapeHtml((message.author.displayName || '?').slice(0, 1).toUpperCase())}</div>`;

    const badges = [
        message.author.bot ? '<span class="dc-tag">APP</span>' : '',
        message.editedAt ? '<span class="dc-edited">(edited)</span>' : ''
    ].filter(Boolean).join(' ');

    const reply = message.reference
        ? `<div class="dc-reply">Replying to a message in this channel</div>`
        : '';

    const content = message.content
        ? `<div class="dc-content">${renderContent(message.content, maps)}</div>`
        : (!message.embeds.length && !message.attachments.length ? '<div class="dc-empty">No text content</div>' : '');

    const attachments = message.attachments.length
        ? `<div class="dc-attachments">${message.attachments.map(file => `
            <a class="dc-attachment" href="${escapeHtml(safeUrl(file.url))}" target="_blank" rel="noopener noreferrer">
                <div class="dc-attachment-icon">FILE</div>
                <div class="dc-attachment-info"><strong>${escapeHtml(file.name)}</strong><span>${escapeHtml(formatBytes(file.size))}${file.contentType ? ` • ${escapeHtml(file.contentType)}` : ''}</span></div>
            </a>`).join('')}</div>`
        : '';

    const embeds = message.embeds.length
        ? `<div class="dc-embeds">${message.embeds.map(embed => renderEmbed(embed, maps)).join('')}</div>`
        : '';

    const components = renderComponents(message.components);

    const reactions = message.reactions.length
        ? `<div class="dc-reactions">${message.reactions.map(r => `<span class="dc-reaction">${escapeHtml(r.emoji)} <b>${r.count}</b></span>`).join('')}</div>`
        : '';

    const stickers = message.stickers.length
        ? `<div class="dc-extra">Stickers: ${message.stickers.map(s => escapeHtml(s.name)).join(', ')}</div>`
        : '';

    const dayDivider = showDayDivider
        ? `<div class="dc-day-divider"><span>${escapeHtml(formatDay(message.createdAt))}</span></div>`
        : '';

    const time = new Date(message.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

    return `${dayDivider}<article class="dc-message" id="message-${escapeHtml(message.id)}">
        ${avatar}
        <div class="dc-message-main">
            <div class="dc-message-head">
                <span class="dc-author">${escapeHtml(message.author.displayName)}</span>
                ${badges}
                <time title="${escapeHtml(formatDate(message.createdAt))}">${escapeHtml(time)}</time>
            </div>
            ${reply}
            ${content}
            ${attachments}${embeds}${components}${stickers}${reactions}
        </div>
    </article>`;
}

function plainMention(text, maps) {
    if (!text) return text;
    const { userMap, roleMap, channelMap } = maps || {};
    return String(text).replace(/<@!?(\d+)>|<@&(\d+)>|<#(\d+)>/g, (full, userId, roleId, channelId) => {
        if (userId) return `@${userMap?.get(userId) || 'Unknown User'}`;
        if (roleId) return `@${roleMap?.get(roleId) || 'unknown-role'}`;
        if (channelId) return `#${channelMap?.get(channelId) || 'unknown-channel'}`;
        return full;
    });
}

function buildPlainText(data) {
    const lines = [];
    lines.push('OSCAR TICKET TRANSCRIPT');
    lines.push('='.repeat(80));
    lines.push(`Ticket: ${data.ticket.ticketId}`);
    lines.push(`Category: ${data.category}`);
    lines.push(`Priority: ${data.priorityLabel}`);
    lines.push(`Status: ${data.ticket.status}`);
    lines.push(`Owner: ${data.ownerLabel} (${data.ticket.userId})`);
    lines.push(`Created: ${data.ticket.createdAt}`);
    lines.push(`Closed: ${data.ticket.closedAt || 'Not closed'}`);
    lines.push(`Claimed by: ${data.claimerLabel || 'Not claimed'}`);
    lines.push(`Duration: ${data.duration}`);
    lines.push(`Messages: ${data.stats.messages}`);
    lines.push(`Attachments: ${data.stats.attachments}`);
    lines.push(`Embeds: ${data.stats.embeds}`);
    lines.push(`Reactions: ${data.stats.reactions}`);
    lines.push('');
    lines.push('TICKET EVENTS');
    lines.push('-'.repeat(80));
    for (const event of data.events) {
        lines.push(`[${formatDate(event.at)}] ${event.action.toUpperCase()} - ${event.actorLabel || 'System'}${event.details ? ` - ${event.details}` : ''}`);
    }
    lines.push('');
    lines.push('MESSAGE HISTORY');
    lines.push('-'.repeat(80));
    for (const message of data.messages) {
        lines.push(`[${formatDate(message.createdAt)}] ${message.author.displayName} (@${message.author.username})${message.author.bot ? ' [BOT]' : ''}`);
        lines.push(`ID: ${message.id}`);
        if (message.reference) lines.push(`Reply to: ${message.reference.messageId}`);
        lines.push(plainMention(message.content, data.maps) || '[No text content]');
        for (const file of message.attachments) lines.push(`Attachment: ${file.name} (${formatBytes(file.size)}) - ${file.url}`);
        for (const embed of message.embeds) {
            lines.push(`Embed: ${embed.title || '[untitled]'}`);
            if (embed.description) lines.push(`  ${embed.description}`);
        }
        if (message.reactions.length) lines.push(`Reactions: ${message.reactions.map(r => `${r.emoji} ${r.count}`).join(', ')}`);
        lines.push('-'.repeat(80));
    }
    return lines.join('\n');
}

// HTML - themed to match Oscar's live Discord channel view
// (dark client theme, native message/embed/button rendering) rather
// than a separate dashboard-style report. Ticket metadata that used
// to live in a sidebar now sits in a compact info strip under the
// channel header instead, keeping the message feed itself a 1:1
// visual match for what staff and the ticket owner actually saw.

function buildHtml(data) {
    let lastDay = null;
    const messageRows = data.messages.map(message => {
        const day = formatDay(message.createdAt);
        const showDivider = day !== lastDay;
        lastDay = day;
        return renderMessage(message, data.maps, showDivider);
    }).join('\n');

    const guildIconLetter = escapeHtml((data.guildName || 'C').slice(0, 1).toUpperCase());
    const guildIcon = data.guildIconUrl
        ? `<img class="dc-server-icon" src="${escapeHtml(safeUrl(data.guildIconUrl))}" alt="">`
        : `<div class="dc-server-icon dc-server-icon-fallback">${guildIconLetter}</div>`;

    const infoChips = [
        ['Status', data.ticket.status],
        ['Priority', data.priorityLabel],
        ['Category', data.category],
        ['Owner', data.ownerLabel],
        ['Claimed by', data.claimerLabel || 'Not claimed'],
        ['Created', formatDate(data.ticket.createdAt)],
        ['Closed', data.ticket.closedAt ? formatDate(data.ticket.closedAt) : 'Not closed'],
        ['Duration', data.duration]
    ].map(([label, value]) => `<div class="dc-chip"><span class="dc-chip-label">${escapeHtml(label)}</span><span class="dc-chip-value">${escapeHtml(String(value))}</span></div>`).join('');

    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(data.ticket.ticketId)} • ${escapeHtml(data.guildName || 'Server')} Ticket Transcript</title>
<style>
:root{--dc-bg:#313338;--dc-bg-secondary:#2b2d31;--dc-bg-tertiary:#1e1f22;--dc-text:#dbdee1;--dc-text-muted:#949ba4;--dc-text-bright:#f2f3f5;--dc-brand:#5865f2;--dc-green:#23a55a;--dc-red:#f23f42;--dc-yellow:#f0b232;--dc-line:#3f4147}
*{box-sizing:border-box}
body{margin:0;background:var(--dc-bg);color:var(--dc-text);font:15px/1.45 "gg sans","Noto Sans","Helvetica Neue",Arial,sans-serif}
.dc-app{max-width:900px;margin:0 auto;min-height:100vh;background:var(--dc-bg);box-shadow:0 0 40px rgba(0,0,0,.4)}
.dc-header{position:sticky;top:0;z-index:3;background:var(--dc-bg-secondary);border-bottom:1px solid var(--dc-line);display:flex;align-items:center;gap:12px;padding:12px 16px}
.dc-server-icon{width:32px;height:32px;border-radius:50%;object-fit:cover;flex:0 0 auto}
.dc-server-icon-fallback{display:grid;place-items:center;background:linear-gradient(135deg,#5865f2,#3d4bd6);font-weight:700;color:#fff;font-size:14px}
.dc-header-text h1{margin:0;font-size:15px;color:var(--dc-text-bright);font-weight:700}
.dc-header-text .dc-channel{color:var(--dc-text-muted);font-size:12px}
.dc-ticket-badge{margin-left:auto;background:var(--dc-bg-tertiary);border:1px solid var(--dc-line);border-radius:6px;padding:5px 10px;font-size:12px;color:var(--dc-text-muted)}
.dc-info-strip{display:flex;flex-wrap:wrap;gap:0;background:var(--dc-bg-tertiary);border-bottom:1px solid var(--dc-line);padding:10px 16px}
.dc-chip{padding:6px 14px;border-right:1px solid var(--dc-line)}
.dc-chip:last-child{border-right:none}
.dc-chip-label{display:block;color:var(--dc-text-muted);font-size:10px;text-transform:uppercase;letter-spacing:.04em}
.dc-chip-value{display:block;color:var(--dc-text-bright);font-size:12.5px;font-weight:500;text-transform:capitalize}
.dc-search{position:sticky;top:57px;z-index:2;background:var(--dc-bg);padding:8px 16px;border-bottom:1px solid var(--dc-line)}
.dc-search input{width:100%;background:var(--dc-bg-tertiary);border:1px solid var(--dc-line);border-radius:8px;color:var(--dc-text);padding:8px 12px;font-size:13px}
.dc-search input::placeholder{color:var(--dc-text-muted)}
.dc-feed{padding:12px 16px 32px}
.dc-day-divider{display:flex;align-items:center;gap:10px;margin:18px 0 10px;color:var(--dc-text-muted);font-size:11px;font-weight:700;text-transform:uppercase}
.dc-day-divider::before,.dc-day-divider::after{content:"";flex:1;height:1px;background:var(--dc-line)}
.dc-message{display:flex;gap:16px;padding:6px 0}
.dc-avatar{width:40px;height:40px;border-radius:50%;object-fit:cover;flex:0 0 auto;margin-top:2px}
.dc-avatar-fallback{display:grid;place-items:center;background:#4e5058;font-weight:700;color:#fff}
.dc-message-main{min-width:0;flex:1}
.dc-message-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dc-author{font-size:15px;font-weight:600;color:var(--dc-text-bright)}
.dc-tag{background:var(--dc-brand);color:#fff;font-size:9px;font-weight:700;border-radius:3px;padding:1px 4px;line-height:1.4}
.dc-edited{color:var(--dc-text-muted);font-size:10px}
.dc-message-head time{color:var(--dc-text-muted);font-size:11px}
.dc-reply{color:var(--dc-text-muted);font-size:12px;margin:2px 0}
.dc-content{color:var(--dc-text);white-space:normal;overflow-wrap:anywhere;font-size:15px}
.dc-empty{color:var(--dc-text-muted);font-style:italic;font-size:13px}
.mention{background:rgba(88,101,242,.3);color:#c9cdfb;padding:0 2px;border-radius:3px;font-weight:500}
.mention-role{background:rgba(88,101,242,.3)}
.mention-channel{background:rgba(255,255,255,.08);color:#c9c9d6}
.dc-attachments{margin-top:6px}
.dc-attachment{display:flex;gap:10px;align-items:center;width:min(420px,100%);padding:10px;background:var(--dc-bg-secondary);border:1px solid var(--dc-line);border-radius:8px;text-decoration:none;color:var(--dc-text);margin:4px 0}
.dc-attachment-icon{font-size:10px;font-weight:700;color:var(--dc-text-muted);background:var(--dc-bg-tertiary);border-radius:4px;padding:6px 8px}
.dc-attachment-info span{display:block;color:var(--dc-text-muted);font-size:11px}
.dc-embeds{margin-top:6px}
.dc-embed{border-left:4px solid var(--dc-brand);background:var(--dc-bg-secondary);border-radius:4px;padding:10px 12px;margin:4px 0;max-width:520px}
.dc-embed-author,.dc-embed-footer{color:var(--dc-text-muted);font-size:12px}
.dc-embed-title{font-weight:700;color:var(--dc-text-bright);margin:2px 0}
.dc-embed-title a{color:#00a8fc;text-decoration:none}
.dc-embed-desc{white-space:pre-wrap;font-size:13.5px;color:var(--dc-text)}
.dc-embed-fields{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.dc-embed-field{min-width:100%}
.dc-embed-field.inline{min-width:30%;flex:1}
.dc-embed-field-name{font-weight:700;font-size:12.5px;color:var(--dc-text-bright)}
.dc-embed-field-value{font-size:13px;color:var(--dc-text);white-space:pre-wrap}
.dc-components{margin-top:8px}
.dc-component-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
.dc-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 14px;border-radius:6px;font-size:13px;font-weight:600;cursor:default;user-select:none}
.btn-primary{background:var(--dc-brand);color:#fff}
.btn-secondary{background:#4e5058;color:#fff}
.btn-success{background:var(--dc-green);color:#fff}
.btn-danger{background:var(--dc-red);color:#fff}
.btn-link{background:transparent;border:1px solid #4e5058;color:var(--dc-text)}
.dc-btn-disabled{opacity:.5}
.dc-select{background:var(--dc-bg-secondary);border:1px solid var(--dc-line);min-width:180px;justify-content:space-between}
.dc-select-caret{color:var(--dc-text-muted)}
.dc-reactions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.dc-reaction{background:rgba(88,101,242,.1);border:1px solid rgba(88,101,242,.3);border-radius:6px;padding:2px 7px;font-size:12.5px;color:var(--dc-text)}
.dc-extra{color:var(--dc-text-muted);margin-top:6px;font-size:12px}
</style></head><body>
<div class="dc-app">
<div class="dc-header">${guildIcon}<div class="dc-header-text"><h1>${escapeHtml(data.guildName || 'Server')}</h1><div class="dc-channel">#${escapeHtml(data.channelName || `ticket-${data.ticket.ticketId.toLowerCase()}`)}</div></div><div class="dc-ticket-badge">${escapeHtml(data.ticket.ticketId)}</div></div>
<div class="dc-info-strip">${infoChips}</div>
<div class="dc-search"><input id="search" placeholder="Search transcript..." oninput="filterMessages(this.value)"></div>
<div class="dc-feed" id="messages">${messageRows || '<div class="dc-empty">No messages were found.</div>'}</div>
</div>
<script>function filterMessages(q){q=q.toLowerCase().trim();document.querySelectorAll('.dc-message').forEach(m=>{m.style.display=!q||m.innerText.toLowerCase().includes(q)?'flex':'none'})}</script>
</body></html>`;
}

async function createTranscriptBundle(channel, ticket, context = {}) {
    const ticketSystem = require('./ticketSystem');
    const messages = await collectMessages(channel);
    const end = ticket.closedAt || ticket.deletedAt || new Date().toISOString();
    const stats = {
        messages: messages.length,
        attachments: messages.reduce((n, m) => n + m.attachments.length, 0),
        embeds: messages.reduce((n, m) => n + m.embeds.length, 0),
        reactions: messages.reduce((n, m) => n + m.reactions.reduce((x, r) => x + r.count, 0), 0),
        uniqueUsers: new Set(messages.map(m => m.author.id)).size,
        botMessages: messages.filter(m => m.author.bot).length
    };

    const maps = await buildMentionMaps(channel.guild, messages, ticket);

    const data = {
        version: 3,
        generatedAt: new Date().toISOString(),
        ticket,
        category: context.category || ticket.categoryKey.replace(/_/g, ' '),
        priorityLabel: ticketSystem.getPriorityConfig(ticket.priority).label,
        ownerLabel: context.ownerLabel || maps.userMap.get(ticket.userId) || `<@${ticket.userId}>`,
        claimerLabel: context.claimerLabel || (ticket.claimedById ? (maps.userMap.get(ticket.claimedById) || `<@${ticket.claimedById}>`) : null),
        guildName: channel.guild?.name || 'Server',
        guildIconUrl: channel.guild?.iconURL?.({ extension: 'png', size: 128 }) || null,
        channelName: channel.name || null,
        duration: formatDuration(ticket.createdAt, end),
        events: Array.isArray(ticket.events) ? ticket.events : [],
        stats,
        messages,
        maps
    };

    const html = Buffer.from(buildHtml(data), 'utf8');
    const text = Buffer.from(buildPlainText(data), 'utf8');
    // `maps` holds Map instances used only for HTML rendering - leave them
    // out of the JSON export, which is meant to be plain, portable data.
    const { maps: _omitMaps, ...jsonData } = data;
    const json = Buffer.from(JSON.stringify(jsonData, null, 2), 'utf8');

    // Discord runs its own inline "code preview" panel for any attachment
    // with a recognized text extension (.html, .txt, .json, ...) - clicking
    // it opens Discord's own viewer instead of prompting a download, and a
    // "SPOILER_" filename prefix only delays that (it still happens once the
    // spoiler is revealed). A .zip has no such preview: Discord treats it as
    // an opaque binary file and always renders a plain, non-blurred
    // download card. Bundling all three exports into one zip also means a
    // single attachment instead of three, and unzipping restores the real
    // ".html" file with its normal OS/browser file association, so double-
    // clicking it after extracting opens it correctly in the browser.
    const zip = createZip([
        { name: `${ticket.ticketId}-transcript.html`, data: html },
        { name: `${ticket.ticketId}-transcript.txt`, data: text },
        { name: `${ticket.ticketId}-transcript.json`, data: json }
    ]);

    const zipAttachment = () => new AttachmentBuilder(zip, {
        name: `${ticket.ticketId}-transcript.zip`,
        description: 'Oscar ticket transcript (html, txt, json)'
    });

    // Build a fresh AttachmentBuilder per destination - discord.js consumes
    // the Buffer reference per-send, and DM + archive channel both need
    // their own instance from the same underlying zip bytes.
    const dmAttachment = zipAttachment();

    return {
        data,
        html,
        text,
        json,
        zip,
        dmAttachment,
        attachments: [zipAttachment()]
    };
}

module.exports = {
    createTranscriptBundle,
    collectMessages,
    formatBytes,
    formatDate,
    formatDuration
};