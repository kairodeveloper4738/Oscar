'use strict';

// Security of the dashboard over real HTTP: headers, sessions and cookies,
// forged changes, other people's servers, secrets in responses, rate limits
// and log redaction. Discord is mocked.

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-dash-security-'));
process.env.DATA_DIR = dir;
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');

const { ChannelType } = require('discord.js');
const db = require('../services/database');
const { createDashboard } = require('../dashboard/server');
const security = require('../dashboard/security');
const { redact } = require('../utils/redact');

const GUILD = '111111111111111111';
const OTHER = '999999999999999999';
const CHANNEL = '333333333333333333';
const SECRETS = ['mock-access-token', 'mock-refresh-token', 'app-secret', 'test-session-secret-0123456789abcdef'];

function request(port, method, urlPath, headers = {}, body = '') {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, res => {
            let data = ''; res.setEncoding('utf8'); res.on('data', c => data += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject); if (body) req.write(body); req.end();
    });
}

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { console.error(`  FAIL  ${name}\n        ${error.stack}`); process.exitCode = 1; }
}

function build(envOverrides = {}) {
    const guild = {
        id: GUILD, name: 'Security Test', memberCount: 5, iconURL: () => null, ownerId: '222222222222222222',
        channels: { cache: new Map([[CHANNEL, { id: CHANNEL, name: 'general', type: ChannelType.GuildText, rawPosition: 1 }]]) },
        roles: { cache: new Map([[GUILD, { id: GUILD, name: '@everyone', position: 0, permissions: { has: () => false } }]]) },
        members: { me: {}, cache: new Map(), fetch: async () => {} }
    };
    const other = { id: OTHER, name: 'Not yours', channels: { cache: new Map() }, roles: { cache: new Map() }, members: { cache: new Map() } };
    const client = { guilds: { cache: new Map([[GUILD, guild], [OTHER, other]]) }, commands: new Map() };

    const calls = [];
    let userNumber = 0;
    const fetchImpl = async (url, options = {}) => {
        calls.push(String(url));
        const reply = value => ({ ok: true, status: 200, json: async () => value });
        if (String(url).endsWith('/oauth2/token')) return reply({ access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', expires_in: 3600 });
        if (String(url).endsWith('/oauth2/token/revoke')) return reply({});
        if (String(url).endsWith('/users/@me')) return reply({ id: '222222222222222222', username: 'Tester', global_name: `Tester ${userNumber++}` });
        return reply([{ id: GUILD, name: 'Security Test', permissions: '32', icon: null }, { id: OTHER, name: 'Not yours', permissions: '0', icon: null }]);
    };
    const warnings = [];
    const dashboard = createDashboard({
        client, db, logger: { info() {}, error() {}, warn: m => warnings.push(m) }, fetchImpl,
        env: { DASHBOARD_ENABLED: 'true', CLIENT_ID: '555555555555555555', CLIENT_SECRET: 'app-secret', DASHBOARD_REDIRECT_URI: 'http://127.0.0.1/oauth/callback', DASHBOARD_SESSION_SECRET: 'test-session-secret-0123456789abcdef', NODE_ENV: 'test', ...envOverrides }
    });
    const server = http.createServer(async (req, res) => { if (!await dashboard.handle(req, res)) { res.writeHead(404); res.end(); } });
    return { dashboard, server, calls, warnings, client };
}

async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return server.address().port;
}

async function signIn(port, extra = {}) {
    const login = await request(port, 'GET', '/dashboard/login', extra);
    const state = new URL(login.headers.location).searchParams.get('state');
    const callback = await request(port, 'GET', `/oauth/callback?state=${encodeURIComponent(state)}&code=mock`, extra);
    const raw = callback.headers['set-cookie']?.[0] || '';
    const cookie = raw.split(';')[0];
    const me = cookie ? JSON.parse((await request(port, 'GET', '/dashboard/api/me', { Cookie: cookie })).body) : null;
    return { cookie, raw, csrf: me?.csrf, me };
}

(async () => {
    const { dashboard, server, calls, warnings } = build();
    const port = await listen(server);
    const session = await signIn(port);
    const base = `/dashboard/api/guilds/${GUILD}`;
    const headers = { Cookie: session.cookie, 'X-CSRF-Token': session.csrf, 'Content-Type': 'application/json' };

    await test('every page carries the security headers and a strict content policy', async () => {
        const page = await request(port, 'GET', '/dashboard', { Cookie: session.cookie });
        const h = page.headers;
        assert.equal(h['x-frame-options'], 'DENY');
        assert.equal(h['x-content-type-options'], 'nosniff');
        assert.match(h['strict-transport-security'], /max-age=\d+/);
        assert.match(h['permissions-policy'], /camera=\(\)/);
        assert.equal(h['cross-origin-opener-policy'], 'same-origin');
        const csp = h['content-security-policy'];
        assert.match(csp, /script-src 'self'(;|$)/);
        assert.match(csp, /style-src 'self';/, 'no inline style sheets');
        assert.doesNotMatch(csp, /script-src[^;]*unsafe/);
        assert.match(csp, /object-src 'none'/);
        assert.match(csp, /frame-ancestors 'none'/);
        assert.match(csp, /img-src 'self' https:\/\/cdn\.discordapp\.com/, 'pictures only from Discord');
        assert.doesNotMatch(csp, /img-src[^;]*\shttps:(;|\s)/, 'not every https site');
        const api = await request(port, 'GET', '/dashboard/api/me', { Cookie: session.cookie });
        assert.equal(api.headers['cache-control'], 'no-store');
    });

    await test('no response ever contains a token, the client secret or the session secret', async () => {
        const paths = ['/dashboard/api/me', `${base}/overview`, `${base}/settings`, `${base}/modules`, `${base}/automod`, `${base}/raid`, `${base}/logs`, `${base}/honeypot`, `${base}/levels`, `${base}/designs`, `${base}/tickets`, `${base}/automessage`, `${base}/autoresponder`, `${base}/embeds`, `${base}/rolemenus`, `${base}/commands`, '/dashboard', '/dashboard/static/app.js', '/dashboard/static/app.css'];
        for (const p of paths) {
            const res = await request(port, 'GET', p, { Cookie: session.cookie });
            for (const secret of SECRETS) assert.ok(!res.body.includes(secret), `${p} leaked a secret`);
            assert.ok(!JSON.stringify(res.headers).includes('mock-'), `${p} leaked a secret in a header`);
        }
    });

    await test('the session cookie is HttpOnly, SameSite and never holds the token itself', () => {
        assert.match(session.raw, /HttpOnly/);
        assert.match(session.raw, /SameSite=Lax/);
        assert.doesNotMatch(session.raw, /mock-access-token/);
        assert.doesNotMatch(decodeURIComponent(session.cookie), /\.\.|mock/);
    });

    await test('a forged or tampered cookie is not a session', async () => {
        const id = decodeURIComponent(session.cookie.split('=')[1]).split('.')[0];
        for (const cookie of [`oscar_dash=${id}.AAAA`, `oscar_dash=${id}`, 'oscar_dash=.', 'oscar_dash=', `oscar_dash=${encodeURIComponent('x.y')}`]) {
            assert.equal((await request(port, 'GET', '/dashboard/api/me', { Cookie: cookie })).status, 401, cookie);
        }
    });

    await test('a change without the CSRF token, with a wrong one, or from another website is refused', async () => {
        const body = JSON.stringify({ id: 'automod', on: true });
        assert.equal((await request(port, 'PUT', `${base}/modules`, { Cookie: session.cookie, 'Content-Type': 'application/json' }, body)).status, 403);
        assert.equal((await request(port, 'PUT', `${base}/modules`, { ...headers, 'X-CSRF-Token': 'wrong' }, body)).status, 403);
        assert.equal((await request(port, 'PUT', `${base}/modules`, { ...headers, Origin: 'https://evil.example' }, body)).status, 403);
        assert.equal((await request(port, 'PUT', `${base}/modules`, { ...headers, Origin: 'http://127.0.0.1' }, body)).status, 200, 'the real site works');
    });

    await test('only JSON objects are accepted for a change', async () => {
        assert.equal((await request(port, 'PUT', `${base}/modules`, { ...headers, 'Content-Type': 'text/plain' }, '{"id":"automod"}')).status, 415);
        assert.equal((await request(port, 'PUT', `${base}/modules`, { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }, 'id=automod')).status, 415);
        assert.equal((await request(port, 'PUT', `${base}/modules`, headers, '[1,2]')).status, 400);
        assert.equal((await request(port, 'PUT', `${base}/modules`, headers, 'not json')).status, 400);
        const huge = await request(port, 'PUT', `${base}/modules`, headers, JSON.stringify({ x: 'y'.repeat(200000) })).catch(error => ({ status: error.code === 'ECONNRESET' || error.code === 'EPIPE' ? 413 : 0 }));
        assert.equal(huge.status, 413, 'refused as too large');
    });

    await test('a server the member cannot manage cannot be read or changed, on any page', async () => {
        const other = `/dashboard/api/guilds/${OTHER}`;
        for (const p of ['overview', 'settings', 'modules', 'automod', 'raid', 'logs', 'honeypot', 'levels', 'designs', 'tickets', 'automessage', 'autoresponder', 'embeds', 'rolemenus', 'tags', 'sticky', 'commands']) {
            const res = await request(port, 'GET', `${other}/${p}`, { Cookie: session.cookie });
            assert.ok([403, 404].includes(res.status), `${p} gave ${res.status}`);
        }
        for (const [method, p] of [['PUT', 'modules'], ['PUT', 'automod'], ['PUT', 'commands'], ['POST', 'embeds'], ['POST', 'rolemenus'], ['PUT', 'designs'], ['POST', 'automessage/post']]) {
            const res = await request(port, method, `${other}/${p}`, headers, '{}');
            assert.ok([403, 404].includes(res.status), `${method} ${p} gave ${res.status}`);
        }
        assert.ok([403, 404].includes((await request(port, 'GET', '/dashboard/api/guilds/not-a-number/modules', { Cookie: session.cookie })).status));
    });

    await test('static files cannot reach anything outside the static folder', async () => {
        for (const p of ['/dashboard/static/..%2F..%2F.env', '/dashboard/static/%2e%2e/server.js', '/dashboard/static/..%5Cserver.js', '/dashboard/static/app.js%00.css', '/dashboard/static/.env', '/dashboard/static/security.js']) {
            const res = await request(port, 'GET', p);
            // Either not found, or just the ordinary page. Never the contents of a file.
            assert.ok(res.status === 404 || /<div id="app"/.test(res.body), p);
            assert.ok(!/require\(|RateLimiter|CLIENT_SECRET/.test(res.body), p);
        }
    });

    await test('the public leaderboard does not exist until a server switches it on', async () => {
        assert.equal((await request(port, 'GET', `/dashboard/leaderboard/${GUILD}`)).status, 404);
        assert.equal((await request(port, 'GET', `/dashboard/leaderboard/${GUILD}/data`)).status, 404);
        assert.equal((await request(port, 'GET', `/dashboard/leaderboard/${OTHER}/data`)).status, 404);
        await request(port, 'PUT', `${base}/levels`, headers, JSON.stringify({ publicLeaderboard: true }));
        const open = await request(port, 'GET', `/dashboard/leaderboard/${GUILD}/data`);
        assert.equal(open.status, 200);
        const data = JSON.parse(open.body);
        assert.deepEqual(Object.keys(data).sort(), ['entries', 'icon', 'name'], 'only the name, picture and top members');
        await request(port, 'PUT', `${base}/levels`, headers, JSON.stringify({ publicLeaderboard: false }));
        assert.equal((await request(port, 'GET', `/dashboard/leaderboard/${GUILD}/data`)).status, 404);
    });

    await test('logging out ends the session and tells Discord to forget the sign-in', async () => {
        const second = await signIn(port);
        const out = await request(port, 'POST', '/dashboard/logout', { Cookie: second.cookie, 'X-CSRF-Token': second.csrf, 'Content-Type': 'application/json' }, '{}');
        assert.equal(out.status, 200);
        assert.equal((await request(port, 'GET', '/dashboard/api/me', { Cookie: second.cookie })).status, 401);
        await new Promise(r => setTimeout(r, 50));
        assert.ok(calls.some(c => c.endsWith('/oauth2/token/revoke')), 'the token was revoked');
        const forged = await signIn(port);
        await request(port, 'POST', '/dashboard/logout', { Cookie: forged.cookie, 'Content-Type': 'application/json' }, '{}');
        assert.equal((await request(port, 'GET', '/dashboard/api/me', { Cookie: forged.cookie })).status, 200, 'a log out without the token does not end it');
    });

    await test('one member can only hold a few sessions at once', async () => {
        const first = await signIn(port);
        for (let i = 0; i < 6; i++) await signIn(port);
        assert.equal((await request(port, 'GET', '/dashboard/api/me', { Cookie: first.cookie })).status, 401, 'the oldest was dropped');
    });

    await test('changes that send Discord messages are limited per minute', async () => {
        const burst = await signIn(port);
        const h = { Cookie: burst.cookie, 'X-CSRF-Token': burst.csrf, 'Content-Type': 'application/json' };
        let blocked = 0;
        for (let i = 0; i < 16; i++) {
            const res = await request(port, 'POST', `${base}/embeds`, h, JSON.stringify({ channelId: CHANNEL, embed: { title: 'x' } }));
            if (res.status === 429) blocked++;
        }
        assert.ok(blocked >= 3, `expected the sends to be limited, ${blocked} were`);
    });

    server.close(); dashboard.close();

    await test('too many sign-in attempts from one place are slowed down', async () => {
        const fresh = build();
        const p = await listen(fresh.server);
        const results = [];
        for (let i = 0; i < 26; i++) results.push(await request(p, 'GET', '/dashboard/login', { 'X-Forwarded-For': '203.0.113.9' }));
        const limited = results.filter(r => r.status === 429);
        assert.ok(limited.length >= 5, 'attempts after the limit are refused');
        assert.ok(Number(limited[0].headers['retry-after']) >= 1);
        assert.equal((await request(p, 'GET', '/dashboard/login', { 'X-Forwarded-For': '203.0.113.77' })).status, 302, 'another address is not affected');
        fresh.server.close(); fresh.dashboard.close();
    });

    await test('on https the cookie is Secure and uses the __Host- prefix', async () => {
        const secure = build({ DASHBOARD_REDIRECT_URI: 'https://oscar.example.com/oauth/callback', DASHBOARD_URL: 'https://oscar.example.com' });
        const p = await listen(secure.server);
        const s = await signIn(p);
        assert.match(s.raw, /^__Host-oscar_dash=/);
        assert.match(s.raw, /; Secure/);
        assert.match(s.raw, /Path=\//);
        assert.doesNotMatch(s.raw, /Domain=/);
        const ok = await request(p, 'PUT', `/dashboard/api/guilds/${GUILD}/modules`, { Cookie: s.cookie, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json', Origin: 'https://oscar.example.com' }, JSON.stringify({ id: 'automod', on: true }));
        assert.equal(ok.status, 200);
        secure.server.close(); secure.dashboard.close();
    });

    await test('the session secret is never the OAuth secret, and a missing one is replaced, not guessed', () => {
        const warned = [];
        const missing = security.sessionSecret({ CLIENT_SECRET: 'app-secret' }, m => warned.push(m));
        assert.notEqual(missing, 'app-secret');
        assert.ok(missing.length >= 48);
        assert.equal(warned.length, 1);
        assert.notEqual(security.sessionSecret({}, () => {}), missing, 'random every time');
        const weak = [];
        assert.equal(security.sessionSecret({ DASHBOARD_SESSION_SECRET: 'x'.repeat(20) }, m => weak.push(m)), 'x'.repeat(20));
        assert.equal(weak.length, 1, 'a short one is used but reported');
        assert.equal(warnings.length, 0, 'a good secret is not reported');
    });

    await test('secrets are removed from log lines', () => {
        const token = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OQ.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';
        assert.ok(!redact(`login failed with ${token}`).includes(token));
        assert.ok(!redact('{"client_secret":"s3cr3tvalue123","x":1}').includes('s3cr3tvalue123'));
        assert.ok(!redact('Authorization: Bearer abcdefghijklmnop1234').includes('abcdefghijklmnop1234'));
        assert.ok(!redact('access_token=abc123456789&x=1').includes('abc123456789'));
        assert.equal(redact('Auto message 4 skipped: the channel no longer exists.'), 'Auto message 4 skipped: the channel no longer exists.', 'ordinary text is untouched');
    });

    console.log(`\n${passed} passed`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* may stay locked on Windows */ }
})();
