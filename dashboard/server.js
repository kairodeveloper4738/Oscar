'use strict';

// Oscar's optional, authenticated guild dashboard.
// Uses Discord OAuth2 (identify + guilds), signed opaque session cookies,
// per-request Manage Server checks, CSRF protection, strict field allowlists,
// and the existing guild settings store. No second feature/config registry.

const crypto = require('crypto');
const { URL, URLSearchParams } = require('url');
const fs = require('fs');
const path = require('path');
const { createLimiter, clientIp } = require('../utils/rateLimit');
const views = require('./views');
const stats = require('./stats');

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;
const SNOWFLAKE = /^\d{17,20}$/;
const sessions = new Map();
const states = new Map();

const SETTINGS = Object.freeze({
    welcome_channel_id: { type: 'snowflake', label: 'Welcome channel ID' },
    welcome_message: { type: 'text', max: 1000, label: 'Welcome message' },
    welcome_enabled: { type: 'boolean', label: 'Welcome messages enabled' },
    goodbye_channel_id: { type: 'snowflake', label: 'Goodbye channel ID' },
    goodbye_message: { type: 'text', max: 1000, label: 'Goodbye message' },
    goodbye_enabled: { type: 'boolean', label: 'Goodbye messages enabled' },
    log_channel_id: { type: 'snowflake', label: 'Log channel ID' },
    starboard_channel_id: { type: 'snowflake', label: 'Starboard channel ID' },
    starboard_threshold: { type: 'integer', min: 1, max: 100, label: 'Starboard threshold' },
    ticket_inactivity_hours: { type: 'integer', min: 0, max: 720, label: 'Ticket inactivity hours (0 disables)' },
    daily_message_goal: { type: 'integer', min: 1, max: 1000000, label: 'Daily staff message goal' },
    staff_activity_enabled: { type: 'boolean', label: 'Staff activity tracking enabled' },
    automod_enabled: { type: 'boolean', label: 'AutoMod enabled' },
    antispam_enabled: { type: 'boolean', label: 'Anti-spam enabled' },
    antiraid_enabled: { type: 'boolean', label: 'Anti-raid enabled' },
    xp_enabled: { type: 'boolean', label: 'Message XP enabled' },
    xp_cooldown: { type: 'seconds', min: 5, max: 3600, label: 'XP cooldown (seconds)' },
    prefix: { type: 'text', max: 5, label: 'Prefix (blank answers to both ! and ?)' },
    staff_activity_role_ids: { type: 'role_list', label: 'Staff activity role IDs' },
    ticket_staff_role_ids: { type: 'role_list', label: 'Ticket staff role IDs' }
});

const { escapeHtml } = views;
function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }
function safeEqual(a, b) {
    const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
    return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function sign(value, secret) {
    return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}
function cookieValue(req, name) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return null;
}
const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=15552000',
    // Scripts and styles only come from this site. Server icons come from Discord's image host.
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
};

function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
    res.end(body);
}
function sendJson(res, status, data, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
    res.end(JSON.stringify(data));
}
function redirect(res, location, headers = {}, status = 302) { res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers }); res.end(); return true; }

const ASSET_TYPES = { 'dashboard.css': 'text/css; charset=utf-8', 'dashboard.js': 'text/javascript; charset=utf-8', 'theme.js': 'text/javascript; charset=utf-8' };
const assets = new Map();
for (const [name, type] of Object.entries(ASSET_TYPES)) assets.set(name, { type, body: fs.readFileSync(path.join(__dirname, 'assets', name)) });
views.setAssetVersion(crypto.createHash('sha1').update(Buffer.concat([...assets.values()].map(a => a.body))).digest('hex').slice(0, 8));

function parseBody(req) {
    return new Promise((resolve, reject) => {
        let body = ''; let size = 0;
        req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY_BYTES) { reject(new Error('Request too large')); req.destroy(); return; } body += chunk; });
        req.on('end', () => resolve(new URLSearchParams(body)));
        req.on('error', reject);
    });
}
function validPermission(guild) {
    try { const p = BigInt(guild.permissions || '0'); return (p & (MANAGE_GUILD | ADMINISTRATOR)) !== 0n; } catch { return false; }
}
function validateSetting(key, raw) {
    const rule = SETTINGS[key];
    if (!rule) return { error: 'Unsupported setting.' };
    const value = String(raw ?? '').trim();
    if (rule.type === 'boolean') return { value: value === '1' || value === 'true' ? 1 : 0 };
    if (rule.type === 'snowflake') {
        if (!value) return { value: null };
        return SNOWFLAKE.test(value) ? { value } : { error: `${rule.label} must be a Discord ID (or blank).` };
    }
    if (rule.type === 'integer' || rule.type === 'seconds') {
        if (!/^\d+$/.test(value)) return { error: `${rule.label} must be a whole number.` };
        const n = Number(value);
        if (n < rule.min || n > rule.max) return { error: `${rule.label} must be between ${rule.min} and ${rule.max}.` };
        return { value: rule.type === 'seconds' ? n * 1000 : n };
    }
    if (rule.type === 'role_list') {
        if (!value) return { value: '' };
        const ids = value.split(/[\s,]+/).filter(Boolean);
        if (ids.length > 30 || ids.some(id => !SNOWFLAKE.test(id))) return { error: `${rule.label} must contain up to 30 valid Discord role IDs.` };
        return { value: [...new Set(ids)].join(',') };
    }
    if (value.length > rule.max) return { error: `${rule.label} must be ${rule.max} characters or fewer.` };
    return { value };
}
function createDashboard({ client, db, logger = console, env = process.env, fetchImpl = global.fetch }) {
    // Per address, per minute: sign-in attempts are the tightest, saving next, browsing loosest.
    const authLimiter = createLimiter({ windowMs: 60 * 1000, max: 20 });
    const saveLimiter = createLimiter({ windowMs: 60 * 1000, max: 30 });
    const pageLimiter = createLimiter({ windowMs: 60 * 1000, max: 240 });
    const clientId = env.CLIENT_ID || '';
    const clientSecret = env.CLIENT_SECRET || '';
    const redirectUri = env.DASHBOARD_REDIRECT_URI || '';
    const secret = env.DASHBOARD_SESSION_SECRET || clientSecret;
    const enabled = String(env.DASHBOARD_ENABLED || '').toLowerCase() === 'true';
    const ready = enabled && clientId && clientSecret && redirectUri && secret && typeof fetchImpl === 'function';

    function cookie(sessionId) {
        const signature = sign(sessionId, secret);
        const secure = String(env.NODE_ENV || '').toLowerCase() === 'production' ? '; Secure' : '';
        return `oscar_dash=${encodeURIComponent(`${sessionId}.${signature}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
    }
    function clearCookie() { return 'oscar_dash=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'; }
    function getSession(req) {
        const raw = cookieValue(req, 'oscar_dash'); if (!raw) return null;
        const split = raw.lastIndexOf('.'); if (split < 1) return null;
        const id = raw.slice(0, split); const sig = raw.slice(split + 1);
        if (!safeEqual(sig, sign(id, secret))) return null;
        const session = sessions.get(id);
        if (!session || session.expiresAt < Date.now()) { sessions.delete(id); return null; }
        session.expiresAt = Date.now() + SESSION_TTL_MS;
        session.id = id;
        return session;
    }
    async function requestJson(url, options) {
        const response = await fetchImpl(url, options);
        if (!response.ok) throw new Error(`Discord OAuth request failed (${response.status})`);
        return response.json();
    }
    async function ensureFreshGuilds(session) {
        const now = Date.now();
        if (session.tokenExpiresAt && session.tokenExpiresAt <= now + 60000) {
            if (!session.refreshToken) throw new Error('Discord OAuth session expired');
            const refreshed = await requestJson('https://discord.com/api/oauth2/token', {
                method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: session.refreshToken })
            });
            session.accessToken = refreshed.access_token;
            session.refreshToken = refreshed.refresh_token || session.refreshToken;
            session.tokenExpiresAt = now + Number(refreshed.expires_in || 3600) * 1000;
        }
        if (!session.guildsFetchedAt || now - session.guildsFetchedAt > 60000) {
            const guilds = await requestJson('https://discord.com/api/users/@me/guilds', { headers: { Authorization: `Bearer ${session.accessToken}` } });
            session.guilds = guilds.filter(validPermission);
            session.guildsFetchedAt = now;
        }
    }
    // The server as the pages need it: its channels and roles from Discord's cache, plus its icon.
    function guildView(botGuild) {
        const iconUrl = typeof botGuild.iconURL === 'function' ? botGuild.iconURL({ size: 64, extension: 'png' }) : null;
        return Object.assign(Object.create(botGuild), { iconUrl });
    }

    // Signed in, allowed to manage this server, and Oscar is in it. Sends the refusal itself.
    async function authorize(req, res, guildId, { json = false } = {}) {
        const session = getSession(req);
        if (!session) {
            if (json) sendJson(res, 401, { ok: false, errors: ['Your session expired. Sign in again.'] }); else redirect(res, '/dashboard/login');
            return null;
        }
        await ensureFreshGuilds(session);
        const authGuild = session.guilds.find(g => g.id === guildId); const botGuild = client.guilds.cache.get(guildId);
        if (!authGuild || !validPermission(authGuild) || !botGuild) {
            if (json) sendJson(res, 403, { ok: false, errors: ['You cannot manage this server or Oscar is not installed there.'] });
            else send(res, 403, views.bare({ title: 'Access denied', body: views.message('Access denied', 'You cannot manage this server or Oscar is not installed there.') }));
            return null;
        }
        return { session, authGuild, botGuild };
    }
    async function handle(req, res) {
        if (!req.url || !req.url.startsWith('/dashboard') && !req.url.startsWith('/oauth/callback')) return false;
        if (!ready) { send(res, 503, views.bare({ title: 'Dashboard unavailable', body: views.message('Dashboard is not configured', 'Set DASHBOARD_ENABLED=true, CLIENT_SECRET, DASHBOARD_REDIRECT_URI and DASHBOARD_SESSION_SECRET in the environment.') })); return true; }
        const url = new URL(req.url, 'http://localhost');

        const assetMatch = req.method === 'GET' && url.pathname.match(/^\/dashboard\/assets\/([a-z.]+)$/);
        if (assetMatch) {
            const asset = assets.get(assetMatch[1]);
            if (!asset) { send(res, 404, views.bare({ title: 'Not found', body: views.message('Not found', 'That file does not exist.') })); return true; }
            res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'public, max-age=3600', ...SECURITY_HEADERS });
            res.end(asset.body);
            return true;
        }

        // Slow down floods and password-guessing style retries before doing any work.
        const ip = clientIp(req, env);
        const isAuthRoute = url.pathname === '/dashboard/login' || url.pathname === '/oauth/callback';
        const isWrite = url.pathname === '/dashboard/save' || url.pathname === '/dashboard/revert';
        const limit = (isAuthRoute ? authLimiter : isWrite ? saveLimiter : pageLimiter).hit(`${isWrite ? 'save' : isAuthRoute ? 'auth' : 'page'}:${ip}`);
        if (!limit.allowed) {
            send(res, 429, views.bare({ title: 'Slow down', body: views.message('Too many requests', 'Wait a moment and try again.') }), { 'Retry-After': String(limit.retryAfterSeconds) });
            return true;
        }

        try {
            if (req.method === 'GET' && url.pathname === '/dashboard/login') {
                const state = randomToken(24); states.set(state, Date.now() + STATE_TTL_MS);
                const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'identify guilds', state });
                return redirect(res, `https://discord.com/oauth2/authorize?${params}`);
            }
            if (req.method === 'GET' && url.pathname === '/oauth/callback') {
                const state = url.searchParams.get('state'); const expires = states.get(state); states.delete(state);
                if (!state || !expires || expires < Date.now() || !url.searchParams.get('code')) { send(res, 400, views.bare({ title: 'Login failed', body: views.message('Login could not be verified', 'Restart the login process.') + '<a class="btn" href="/dashboard/login">Try again</a>' })); return true; }
                const token = await requestJson('https://discord.com/api/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: redirectUri }) });
                const [user, guilds] = await Promise.all([
                    requestJson('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${token.access_token}` } }),
                    requestJson('https://discord.com/api/users/@me/guilds', { headers: { Authorization: `Bearer ${token.access_token}` } })
                ]);
                const id = randomToken(); sessions.set(id, { userId: user.id, username: user.global_name || user.username, accessToken: token.access_token, refreshToken: token.refresh_token || null, tokenExpiresAt: Date.now() + Number(token.expires_in || 3600) * 1000, guilds: guilds.filter(validPermission), guildsFetchedAt: Date.now(), csrf: randomToken(24), expiresAt: Date.now() + SESSION_TTL_MS });
                return redirect(res, '/dashboard', { 'Set-Cookie': cookie(id) });
            }
            if (req.method === 'GET' && url.pathname === '/dashboard') {
                const session = getSession(req);
                if (!session) { send(res, 200, views.signIn()); return true; }
                await ensureFreshGuilds(session);
                const guilds = session.guilds
                    .filter(g => client.guilds.cache.has(g.id))
                    .map(g => ({ id: g.id, name: g.name, iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : null }));
                send(res, 200, views.serverPicker({ user: session, guilds })); return true;
            }
            if (req.method === 'GET' && url.pathname === '/dashboard/guild') {
                const access = await authorize(req, res, url.searchParams.get('id'));
                if (!access) return true;
                const { session, botGuild } = access;
                const pageId = url.searchParams.get('page') || 'overview';
                if (!Object.hasOwn(views.PAGES, pageId)) { send(res, 404, views.bare({ title: 'Not found', body: views.message('Page not found', 'That dashboard page does not exist.') })); return true; }

                const config = db.guild(botGuild.id);
                if (pageId === 'overview') { send(res, 200, views.overviewPage({ guild: guildView(botGuild), user: session })); return true; }
                if (pageId === 'appearance') { send(res, 200, views.appearancePage({ guild: guildView(botGuild), user: session })); return true; }
                if (pageId === 'history') {
                    const before = Number.parseInt(url.searchParams.get('before') || '', 10);
                    const result = typeof db.listSettingChanges === 'function'
                        ? db.listSettingChanges(botGuild.id, { limit: 20, before: Number.isInteger(before) ? before : null })
                        : { entries: [], nextBefore: null };
                    send(res, 200, views.historyPage({ guild: guildView(botGuild), user: session, csrf: session.csrf, config, settings: SETTINGS, result, notice: url.searchParams.get('done') }));
                    return true;
                }
                send(res, 200, views.settingsPage({ pageId, guild: guildView(botGuild), config, settings: SETTINGS, user: session, csrf: session.csrf })); return true;
            }
            if (req.method === 'GET' && url.pathname === '/dashboard/api/overview') {
                const access = await authorize(req, res, url.searchParams.get('id'), { json: true });
                if (!access) return true;
                const { botGuild } = access;
                sendJson(res, 200, stats.overview({
                    client, db, guild: botGuild, config: db.guild(botGuild.id),
                    modules: views.MODULES.map(m => ({ key: m.key, label: m.label, href: views.pageUrl(botGuild.id, m.page) })),
                    labelFor: key => views.FIELDS[key]?.title || key
                }));
                return true;
            }
            if (req.method === 'POST' && url.pathname === '/dashboard/save') {
                const wantsJson = /application\/json/.test(req.headers.accept || '');
                const session = getSession(req);
                if (!session) { if (wantsJson) sendJson(res, 401, { ok: false, errors: ['Your session expired. Sign in again.'] }); else redirect(res, '/dashboard/login'); return true; }
                const form = await parseBody(req);
                const fail = (status, errors, pageId = null, guildId = null) => {
                    if (wantsJson) { sendJson(res, status, { ok: false, errors }); return true; }
                    const botGuild = client.guilds.cache.get(guildId);
                    if (botGuild && pageId && views.PAGE_KEYS[pageId]) {
                        send(res, status, views.settingsPage({ pageId, guild: guildView(botGuild), config: db.guild(guildId), settings: SETTINGS, user: session, csrf: session.csrf, notice: { kind: 'error', text: errors.join(' ') } }));
                    } else {
                        send(res, status, views.bare({ title: 'Not saved', body: views.message('Not saved', errors.join(' ')) }));
                    }
                    return true;
                };
                if (!safeEqual(form.get('csrf') || '', session.csrf)) return fail(403, ['The request could not be verified. Reload the page and try again.']);
                await ensureFreshGuilds(session);
                const guildId = form.get('guild_id');
                const authGuild = session.guilds.find(g => g.id === guildId); const botGuild = client.guilds.cache.get(guildId);
                if (!authGuild || !validPermission(authGuild) || !botGuild) return fail(403, ['You cannot manage this server or Oscar is not installed there.']);

                // A page only saves its own settings, so a form for one page can never switch off another page's.
                const pageId = form.get('page');
                if (pageId && !Object.hasOwn(views.PAGE_KEYS, pageId)) return fail(400, ['Unknown settings page.']);
                const keys = pageId ? views.PAGE_KEYS[pageId] : Object.keys(SETTINGS);

                const updates = []; const errors = [];
                for (const key of keys) {
                    const rule = SETTINGS[key];
                    let raw;
                    if (rule.type === 'boolean') raw = form.has(key) ? '1' : '0';
                    else if (rule.type === 'role_list' && pageId) raw = form.has(`${key}__present`) ? form.getAll(key).join(' ') : null;
                    else raw = form.get(key);
                    if (raw === null) continue;
                    const result = validateSetting(key, raw);
                    if (result.error) errors.push(result.error); else updates.push([key, result.value]);
                }
                if (errors.length) return fail(400, errors, pageId, guildId);

                const before = { ...db.guild(guildId) };
                // Recorded in the setting history with who made the change.
                const apply = () => { for (const [key, value] of updates) db.setGuild(guildId, key, value); };
                if (typeof db.runAs === 'function') db.runAs({ id: session.userId, name: session.username }, 'dashboard', apply); else apply();
                const after = db.guild(guildId);
                const changed = updates.map(([key]) => key).filter(key => String(before[key] ?? '') !== String(after[key] ?? ''));
                logger.info?.('Dashboard settings saved', { guildId, userId: session.userId, changed });

                const text = changed.length ? `Saved: ${changed.map(k => views.FIELDS[k]?.title || k).join(', ')}.` : 'Saved. Nothing was different.';
                if (wantsJson) { sendJson(res, 200, { ok: true, message: text, changed }); return true; }
                if (pageId) { send(res, 200, views.settingsPage({ pageId, guild: guildView(botGuild), config: after, settings: SETTINGS, user: session, csrf: session.csrf, notice: { kind: 'ok', text: `Saved successfully. ${text}` } })); return true; }
                send(res, 200, views.bare({ title: 'Saved', body: views.message('Saved successfully', text) })); return true;
            }
            if (req.method === 'POST' && url.pathname === '/dashboard/revert') {
                const session = getSession(req);
                if (!session) return redirect(res, '/dashboard/login');
                const form = await parseBody(req);
                if (!safeEqual(form.get('csrf') || '', session.csrf)) { send(res, 403, views.bare({ title: 'Not saved', body: views.message('Not saved', 'The request could not be verified. Reload the page and try again.') })); return true; }
                await ensureFreshGuilds(session);
                const guildId = form.get('guild_id');
                const authGuild = session.guilds.find(g => g.id === guildId);
                if (!authGuild || !validPermission(authGuild) || !client.guilds.cache.has(guildId)) { send(res, 403, views.bare({ title: 'Access denied', body: views.message('Access denied', 'You cannot manage this server or Oscar is not installed there.') })); return true; }

                const changeId = Number.parseInt(form.get('change_id') || '', 10);
                const outcome = Number.isInteger(changeId) && typeof db.revertSettingChange === 'function'
                    ? db.revertSettingChange(guildId, changeId, { id: session.userId, name: session.username })
                    : { ok: false, reason: 'not_found' };
                if (outcome.ok) logger.info?.('Dashboard setting reverted', { guildId, userId: session.userId, changeId });
                return redirect(res, `${views.pageUrl(guildId, 'history')}&done=${outcome.ok ? 'reverted' : outcome.reason}`, {}, 303);
            }
            if (req.method === 'POST' && url.pathname === '/dashboard/logout') {
                const session = getSession(req); const form = await parseBody(req);
                if (session && safeEqual(form.get('csrf') || '', session.csrf)) sessions.delete(session.id);
                return redirect(res, '/dashboard', { 'Set-Cookie': clearCookie() });
            }
            send(res, 404, views.bare({ title: 'Not found', body: views.message('Page not found', 'That dashboard page does not exist.') + '<a class="btn" href="/dashboard">Dashboard home</a>' })); return true;
        } catch (error) {
            logger.error?.('Dashboard request failed', { error: error.message });
            if (!res.headersSent) send(res, 500, views.bare({ title: 'Dashboard error', body: views.message('Something went wrong', 'Try again. If this continues, contact the bot administrator.') }));
            else res.end();
            return true;
        }
    }
    return { handle, enabled: !!ready, settings: SETTINGS, validateSetting, close() { sessions.clear(); states.clear(); authLimiter.clear(); saveLimiter.clear(); pageLimiter.clear(); } };
}

module.exports = { createDashboard, SETTINGS, validateSetting, escapeHtml, validPermission };
