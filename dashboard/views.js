'use strict';

// Everything the dashboard shows. Pages are plain HTML built on the server and
// work without scripts; dashboard.js only adds the unsaved-changes bar, saving
// without a reload, the overview charts and the appearance choices.

let assetVersion = '1';
function setAssetVersion(version) { assetVersion = String(version); }

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}
const esc = escapeHtml;

const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    general: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    welcome: '<path d="M4 5h16v11H9l-5 4z"/>',
    moderation: '<path d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z"/>',
    community: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
    staff: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5a3 3 0 010 6M18 14c2 .7 3 2.6 3 5"/>',
    history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    appearance: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// What each setting is called and what it does. Only things Oscar really does.
const FIELDS = {
    prefix: { title: 'Text command prefix', help: 'Oscar answers text commands that start with this. Leave it blank to answer to both ! and ?.', kind: 'text' },
    welcome_enabled: { title: 'Send a welcome message', help: 'Post a welcome when someone joins.', kind: 'switch' },
    welcome_channel_id: { title: 'Welcome channel', help: 'Where the welcome is posted.', kind: 'channel' },
    welcome_message: { title: 'Welcome text', help: 'Placeholders: {user}, {username}, {server}.', kind: 'textarea' },
    goodbye_enabled: { title: 'Send a goodbye message', help: 'Post a goodbye when someone leaves.', kind: 'switch' },
    goodbye_channel_id: { title: 'Goodbye channel', help: 'Where the goodbye is posted.', kind: 'channel' },
    goodbye_message: { title: 'Goodbye text', help: 'Placeholders: {user}, {username}, {server}, {duration}, {reason}, {moderator}.', kind: 'textarea' },
    log_channel_id: { title: 'Log channel', help: 'Where Oscar posts its server logs.', kind: 'channel' },
    automod_enabled: { title: 'Word filter', help: 'Remove messages that contain words on the blocked list.', kind: 'switch' },
    antispam_enabled: { title: 'Anti-spam', help: 'Stop message flooding.', kind: 'switch' },
    antiraid_enabled: { title: 'Anti-raid', help: 'Watch for many accounts joining at once.', kind: 'switch' },
    xp_enabled: { title: 'Message XP', help: 'Members earn XP for chatting.', kind: 'switch' },
    xp_cooldown: { title: 'XP cooldown', help: 'Time before the same member can earn XP again.', kind: 'number', unit: 'seconds' },
    starboard_channel_id: { title: 'Starboard channel', help: 'Where popular messages are posted.', kind: 'channel' },
    starboard_threshold: { title: 'Starboard reactions', help: 'Star reactions a message needs to be posted.', kind: 'number', unit: 'reactions' },
    ticket_staff_role_ids: { title: 'Ticket staff roles', help: 'Roles that can see and handle tickets.', kind: 'roles' },
    ticket_inactivity_hours: { title: 'Quiet ticket warning', help: 'Warn a ticket after this many quiet hours and close it a day later if nobody replies. 0 turns it off.', kind: 'number', unit: 'hours' },
    staff_activity_enabled: { title: 'Staff activity tracking', help: 'Count staff messages toward a daily goal.', kind: 'switch' },
    daily_message_goal: { title: 'Daily message goal', help: 'Messages each staff member aims for per day.', kind: 'number', unit: 'messages' },
    staff_activity_role_ids: { title: 'Staff roles for activity', help: 'Members with these roles are counted as staff.', kind: 'roles' }
};

const PAGES = {
    overview: { title: 'Overview', icon: 'overview', group: 'Main' },
    general: {
        title: 'General', icon: 'general', group: 'Server',
        intro: 'How members talk to Oscar.',
        sections: [{ title: 'Commands', keys: ['prefix'] }]
    },
    welcome: {
        title: 'Welcome & goodbye', icon: 'welcome', group: 'Server',
        intro: 'Greet new members and say goodbye when they leave.',
        sections: [
            { title: 'Welcome', keys: ['welcome_enabled', 'welcome_channel_id', 'welcome_message'] },
            { title: 'Goodbye', keys: ['goodbye_enabled', 'goodbye_channel_id', 'goodbye_message'] }
        ]
    },
    moderation: {
        title: 'Moderation', icon: 'moderation', group: 'Server',
        intro: 'Logging and automatic protection.',
        sections: [
            { title: 'Logs', keys: ['log_channel_id'] },
            { title: 'Protection', keys: ['automod_enabled', 'antispam_enabled', 'antiraid_enabled'] }
        ]
    },
    community: {
        title: 'Levels & starboard', icon: 'community', group: 'Server',
        intro: 'Rewards for active members.',
        sections: [
            { title: 'Levels', keys: ['xp_enabled', 'xp_cooldown'] },
            { title: 'Starboard', keys: ['starboard_channel_id', 'starboard_threshold'] }
        ]
    },
    staff: {
        title: 'Staff & tickets', icon: 'staff', group: 'Server',
        intro: 'Who handles tickets and how staff activity is tracked.',
        sections: [
            { title: 'Tickets', keys: ['ticket_staff_role_ids', 'ticket_inactivity_hours'] },
            { title: 'Staff activity', keys: ['staff_activity_enabled', 'daily_message_goal', 'staff_activity_role_ids'] }
        ]
    },
    history: { title: 'Change history', icon: 'history', group: 'Activity' },
    appearance: { title: 'Appearance', icon: 'appearance', group: 'Account' }
};

// Which settings each form page is allowed to save.
const PAGE_KEYS = Object.fromEntries(Object.entries(PAGES)
    .filter(([, page]) => page.sections)
    .map(([id, page]) => [id, page.sections.flatMap(section => section.keys)]));

const MODULES = [
    { key: 'welcome_enabled', label: 'Welcome', page: 'welcome' },
    { key: 'goodbye_enabled', label: 'Goodbye', page: 'welcome' },
    { key: 'automod_enabled', label: 'Word filter', page: 'moderation' },
    { key: 'antispam_enabled', label: 'Anti-spam', page: 'moderation' },
    { key: 'antiraid_enabled', label: 'Anti-raid', page: 'moderation' },
    { key: 'xp_enabled', label: 'Levels', page: 'community' },
    { key: 'staff_activity_enabled', label: 'Staff activity', page: 'staff' }
];

const groupsOfNav = () => {
    const groups = new Map();
    for (const [id, page] of Object.entries(PAGES)) {
        if (!groups.has(page.group)) groups.set(page.group, []);
        groups.get(page.group).push({ id, ...page });
    }
    return groups;
};

const pageUrl = (guildId, pageId) => `/dashboard/guild?id=${encodeURIComponent(guildId)}&page=${encodeURIComponent(pageId)}`;

// Layout

function head(title) {
    return `<!doctype html><html lang="en" data-theme="system" data-accent="blue" data-density="comfortable" data-motion="system"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>${esc(title)} · Oscar</title><link rel="stylesheet" href="/dashboard/assets/dashboard.css?v=${esc(assetVersion)}"><script src="/dashboard/assets/theme.js?v=${esc(assetVersion)}"></script></head>`;
}
const foot = () => `<div class="toasts" role="status" aria-live="polite"></div><script src="/dashboard/assets/dashboard.js?v=${esc(assetVersion)}" defer></script></body></html>`;

function logoutForm(user) {
    return `<form method="post" action="/dashboard/logout"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="btn small" type="submit">Log out</button></form>`;
}

function guildAvatar(guild) {
    const url = guild.iconUrl ?? (typeof guild.iconURL === 'function' ? guild.iconURL({ size: 64, extension: 'png' }) : null);
    return url
        ? `<img class="avatar" src="${esc(url)}" alt="" width="34" height="34">`
        : `<span class="avatar" aria-hidden="true">${esc(String(guild.name || '?').trim().charAt(0).toUpperCase() || '?')}</span>`;
}

/** A page inside a server: sidebar, top bar and content. */
function layout({ title, guild, active, user, body, wide = false }) {
    const nav = [...groupsOfNav()].map(([group, items]) => `<details open><summary>${esc(group)}</summary>${items.map(item =>
        `<a href="${esc(pageUrl(guild.id, item.id))}"${item.id === active ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${esc(item.title)}</span></a>`).join('')}</details>`).join('');

    return `${head(title)}<body><a class="skip" href="#main">Skip to content</a><div class="shell">
<aside class="sidebar" id="sidebar" aria-label="Dashboard navigation">
<div class="brand"><span class="brand-mark" aria-hidden="true">O</span><span>Oscar</span></div>
<a class="switcher" href="/dashboard" aria-label="Switch server">${guildAvatar(guild)}<span class="meta"><span class="name">${esc(guild.name)}</span><span class="sub">Switch server</span></span></a>
<nav class="nav">${nav}</nav>
<div class="sidebar-foot"><span class="who">${esc(user.username || 'Discord user')}</span>${logoutForm(user)}</div>
</aside><div class="scrim"></div>
<div class="content"><header class="topbar"><button class="icon-btn menu-btn" type="button" aria-controls="sidebar" aria-expanded="false" aria-label="Open menu"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.menu}</svg></button><h1>${esc(title)}</h1></header>
<main id="main" class="page${wide ? ' wide' : ''}">${body}</main></div></div>${foot()}`;
}

/** A page with no server: sign-in, the server list and errors. */
function bare({ title, body, user = null }) {
    const bar = user ? `<div class="sidebar-foot"><span class="who">${esc(user.username || 'Discord user')}</span>${logoutForm(user)}</div>` : '';
    return `${head(title)}<body><main id="main" class="bare"><div class="brand"><span class="brand-mark" aria-hidden="true">O</span><span>Oscar</span></div>${body}${bar}</main>${foot()}`;
}

const message = (title, text) => `<div class="card"><div class="card-body"><h2>${esc(title)}</h2><p class="help">${esc(text)}</p></div></div>`;

function signIn() {
    return bare({
        title: 'Dashboard',
        body: `<div class="page-head"><h2>Manage your server</h2><p>Sign in with Discord to change Oscar's settings for servers where you have Manage Server or Administrator.</p></div><a class="btn primary" href="/dashboard/login">Sign in with Discord</a>`
    });
}

function serverPicker({ user, guilds }) {
    const cards = guilds.map(g => `<a class="server-card" href="${esc(pageUrl(g.id, 'overview'))}">${guildAvatar(g)}<span class="name">${esc(g.name)}</span></a>`).join('');
    return bare({
        title: 'Your servers',
        user,
        body: `<div class="page-head"><h2>Your servers</h2><p>Only servers you can manage and where Oscar is installed are shown.</p></div>${cards ? `<div class="servers">${cards}</div>` : '<div class="empty">No servers yet. Add Oscar to a server you manage and it will appear here.</div>'}`
    });
}

function notice(kind, text) {
    return `<div class="alert ${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${esc(text)}</div>`;
}

// Settings pages

function channelsOf(guild) {
    const cache = guild.channels?.cache;
    if (!cache || typeof cache.values !== 'function') return null;
    return [...cache.values()]
        .filter(c => c.type === 0 || c.type === 5)
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
        .map(c => ({ id: c.id, name: c.name }));
}

function rolesOf(guild) {
    const cache = guild.roles?.cache;
    if (!cache || typeof cache.values !== 'function') return null;
    return [...cache.values()]
        .filter(r => r.id !== guild.id && !r.managed)
        .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
        .map(r => ({ id: r.id, name: r.name, color: r.color ? r.hexColor : null }));
}

function control(key, field, rule, value, guild) {
    const id = `f-${key}`;
    const label = esc(field.title);

    if (field.kind === 'switch') {
        return `<span class="switch"><input type="checkbox" role="switch" id="${id}" name="${key}" value="1"${value ? ' checked' : ''}><span class="track" aria-hidden="true"></span></span>`;
    }

    if (field.kind === 'channel') {
        const channels = channelsOf(guild);
        if (!channels) return `<input type="text" id="${id}" name="${key}" value="${esc(value ?? '')}" inputmode="numeric" placeholder="Channel ID" autocomplete="off">`;
        const known = new Set(channels.map(c => c.id));
        const options = channels.map(c => `<option value="${esc(c.id)}"${c.id === value ? ' selected' : ''}># ${esc(c.name)}</option>`).join('');
        const missing = value && !known.has(value) ? `<option value="${esc(value)}" selected>Unavailable channel (${esc(value)})</option>` : '';
        return `<select id="${id}" name="${key}"><option value="">None</option>${missing}${options}</select>`;
    }

    if (field.kind === 'roles') {
        const roles = rolesOf(guild);
        const chosen = new Set(String(value || '').split(',').filter(Boolean));
        if (!roles) return `<input type="text" id="${id}" name="${key}" value="${esc([...chosen].join(' '))}" placeholder="Role IDs separated by spaces" autocomplete="off"><input type="hidden" name="${key}__present" value="1">`;
        const known = new Set(roles.map(r => r.id));
        const rows = roles.map(r => `<label><input type="checkbox" name="${key}" value="${esc(r.id)}"${chosen.has(r.id) ? ' checked' : ''}><span class="dot"${r.color ? ` data-color="${esc(r.color)}"` : ''}></span>${esc(r.name)}</label>`).join('');
        const missing = [...chosen].filter(id2 => !known.has(id2)).map(id2 => `<label><input type="checkbox" name="${key}" value="${esc(id2)}" checked><span class="dot"></span>Unavailable role (${esc(id2)})</label>`).join('');
        return `<fieldset class="roles"><legend class="sr-only">${label}</legend><input type="hidden" name="${key}__present" value="1">${rows || missing ? rows + missing : '<div class="none">This server has no roles Oscar can list.</div>'}</fieldset>`;
    }

    if (field.kind === 'textarea') {
        return `<div><textarea id="${id}" name="${key}" maxlength="${rule.max}">${esc(value ?? '')}</textarea><div class="counter" aria-hidden="true"></div></div>`;
    }

    if (field.kind === 'number') {
        const shown = key === 'xp_cooldown' ? Math.round(Number(value || 60000) / 1000) : value;
        return `<input type="number" id="${id}" name="${key}" value="${esc(shown ?? '')}" min="${rule.min}" max="${rule.max}" inputmode="numeric" aria-describedby="${id}-unit"><span class="sr-only" id="${id}-unit">${esc(field.unit || '')}</span>`;
    }

    return `<input type="text" id="${id}" name="${key}" value="${esc(value ?? '')}" maxlength="${rule.max || 200}" autocomplete="off">`;
}

function settingsPage({ pageId, guild, config, settings, user, csrf, notice: banner }) {
    const page = PAGES[pageId];
    const cards = page.sections.map(section => {
        const rows = section.keys.map(key => {
            const field = FIELDS[key];
            const rule = settings[key];
            const wide = field.kind === 'roles' || field.kind === 'textarea';
            const unit = field.kind === 'number' && field.unit ? ` <span class="tag">${esc(field.unit)}</span>` : '';
            return `<div class="row${wide ? ' stack' : ''}"><div class="row-text"><label for="f-${key}">${esc(field.title)}${unit}</label><p class="help">${esc(field.help)}</p></div><div class="row-control${wide ? ' fill' : ''}">${control(key, field, rule, config[key], guild)}</div></div>`;
        }).join('');
        return `<section class="card"><div class="card-head"><h2>${esc(section.title)}</h2></div>${rows}</section>`;
    }).join('');

    const body = `<div class="page-head"><h2>${esc(page.title)}</h2><p>${esc(page.intro)}</p></div>${banner ? notice(banner.kind, banner.text) : ''}
<form method="post" action="/dashboard/save" data-settings><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="guild_id" value="${esc(guild.id)}"><input type="hidden" name="page" value="${esc(pageId)}">${cards}
<div class="savebar" role="region" aria-label="Unsaved changes" hidden><span>You have unsaved changes</span><button class="btn" type="button" data-reset>Discard</button><button class="btn primary" type="submit">Save changes</button></div>
<noscript><button class="btn primary" type="submit">Save changes</button></noscript></form>`;

    return layout({ title: page.title, guild, active: pageId, user, body });
}

// Overview

function overviewPage({ guild, user }) {
    const lines = n => Array.from({ length: n }, () => '<div class="skeleton line"></div>').join('');
    const body = `<div class="page-head"><h2>${esc(guild.name)}</h2><p>Live numbers from Oscar for this server.</p></div>
<div data-overview data-url="/dashboard/api/overview?id=${esc(encodeURIComponent(guild.id))}">
<div class="grid stats" data-slot="stats">${'<div class="stat"><div class="skeleton line"></div><div class="skeleton line"></div></div>'.repeat(4)}</div>
<section class="card"><div class="card-head"><h3>Modules</h3></div><div class="card-body"><div class="modules" data-slot="modules">${lines(1)}</div></div></section>
<div class="grid charts" data-slot="charts"><div class="card"><div class="card-body"><div class="skeleton tall"></div></div></div><div class="card"><div class="card-body"><div class="skeleton tall"></div></div></div></div>
<div class="grid two" data-slot="recent"><div class="card"><div class="card-body">${lines(3)}</div></div><div class="card"><div class="card-body">${lines(3)}</div></div></div>
<div class="card" data-slot="error" hidden><div class="error-state"><p>The numbers could not be loaded.</p><button class="btn" type="button" data-retry>Try again</button></div></div>
</div>`;
    return layout({ title: 'Overview', guild, active: 'overview', user, body, wide: true });
}

// History

function describeValue(key, value, guild, settings) {
    if (value === null || value === undefined || value === '') return 'None';
    const rule = settings[key];
    if (rule?.type === 'boolean') return String(value) === '1' ? 'On' : 'Off';
    if (key === 'xp_cooldown') return `${Math.round(Number(value) / 1000)} seconds`;
    if (rule?.type === 'snowflake') {
        const channel = guild.channels?.cache?.get?.(String(value));
        return channel ? `#${channel.name}` : 'A channel that no longer exists';
    }
    if (rule?.type === 'role_list') {
        const names = String(value).split(',').filter(Boolean).map(id => guild.roles?.cache?.get?.(id)?.name || 'deleted role');
        return names.join(', ') || 'None';
    }
    const text = String(value);
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

const REVERT_MESSAGES = {
    reverted: { kind: 'ok', text: 'The setting was put back.' },
    already_reverted: { kind: 'error', text: 'That change was already reverted.' },
    changed_since: { kind: 'error', text: 'That setting was changed again since, so it was left as it is.' },
    not_found: { kind: 'error', text: 'That change could not be found.' },
    invalid: { kind: 'error', text: 'The old value is no longer valid, so nothing was changed.' }
};

function historyPage({ guild, user, csrf, config, settings, result, notice: code }) {
    const { entries, nextBefore } = result;
    const items = entries.map(entry => {
        const field = FIELDS[entry.key];
        const title = field?.title || entry.key;
        const canRevert = !entry.reverted_by && String(config[entry.key] ?? '') === String(entry.new_value ?? '');
        const when = new Date(entry.created_at * 1000).toISOString();
        const who = entry.actor_name || (entry.source === 'bot' ? 'Oscar or a command' : 'Unknown');
        const sourceTag = entry.source === 'dashboard' ? 'Dashboard' : entry.source === 'revert' ? 'Revert' : '';
        const action = canRevert
            ? `<form method="post" action="/dashboard/revert"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="guild_id" value="${esc(guild.id)}"><input type="hidden" name="change_id" value="${esc(entry.id)}"><button class="btn small" type="submit">Revert</button></form>`
            : entry.reverted_by ? '<span class="tag">Reverted</span>' : '';
        return `<div class="row change"><div><div class="title">${esc(title)}${sourceTag ? `<span class="tag">${sourceTag}</span>` : ''}</div><div class="vals">${esc(describeValue(entry.key, entry.old_value, guild, settings))} → <b>${esc(describeValue(entry.key, entry.new_value, guild, settings))}</b></div><div class="by">${esc(who)} · <time datetime="${esc(when)}">${esc(when)}</time></div></div><div>${action}</div></div>`;
    }).join('');

    const older = nextBefore ? `<p><a class="btn" href="${esc(pageUrl(guild.id, 'history'))}&amp;before=${esc(nextBefore)}">Older changes</a></p>` : '';
    const banner = Object.hasOwn(REVERT_MESSAGES, code || '') ? REVERT_MESSAGES[code] : null;
    const body = `<div class="page-head"><h2>Change history</h2><p>Every change to this server's settings: what it was, what it became and who changed it. A change can be reverted while the setting is still as that change left it.</p></div>${banner ? notice(banner.kind, banner.text) : ''}
<section class="card history">${items || '<div class="empty">No changes recorded yet. Changes made from now on will appear here.</div>'}</section>${older}`;
    return layout({ title: 'Change history', guild, active: 'history', user, body });
}

// Appearance (kept in this browser only)

function appearancePage({ guild, user }) {
    const choice = (name, value, text, extra = '') => `<label class="choice"><input type="radio" name="${name}" value="${value}"><span>${extra}${esc(text)}</span></label>`;
    const group = (title, help, name, options) => `<div class="row stack"><div class="row-text"><span class="label">${esc(title)}</span><p class="help">${esc(help)}</p></div><div class="row-control fill"><div class="choices" role="radiogroup" aria-label="${esc(title)}">${options.map(o => choice(name, ...o)).join('')}</div></div></div>`;
    const body = `<div class="page-head"><h2>Appearance</h2><p>These choices are saved in this browser only. They do not change anything for other members or for Oscar.</p></div>
<section class="card" data-appearance>
${group('Theme', 'Follow your device, or pick one.', 'theme', [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']])}
${group('Accent colour', 'Used for buttons, switches and highlights.', 'accent', ['blue', 'teal', 'green', 'amber', 'red'].map(c => [c, c[0].toUpperCase() + c.slice(1), `<i class="swatch" data-c="${c}"></i>`]))}
${group('Density', 'Compact fits more on screen.', 'density', [['comfortable', 'Comfortable'], ['compact', 'Compact']])}
${group('Motion', 'Reduce turns off animations. System follows your device setting.', 'motion', [['system', 'System'], ['reduce', 'Reduce']])}
${group('Time format', 'How times are shown in the history and overview.', 'hour', [['auto', 'Automatic'], ['12', '12-hour'], ['24', '24-hour']])}
${group('Time zone', 'Automatic uses this device.', 'zone', [['auto', 'Automatic'], ['utc', 'UTC']])}
<div class="row"><div class="row-text"><span class="label">Reset</span><p class="help">Go back to the default look.</p></div><div class="row-control"><button class="btn" type="button" data-prefs-reset>Reset appearance</button></div></div>
</section>`;
    return layout({ title: 'Appearance', guild, active: 'appearance', user, body });
}

module.exports = {
    escapeHtml, setAssetVersion, PAGES, PAGE_KEYS, FIELDS, MODULES, pageUrl,
    layout, bare, message, signIn, serverPicker, settingsPage, overviewPage, historyPage, appearancePage, describeValue
};
