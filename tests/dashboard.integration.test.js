'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { createDashboard } = require('../dashboard/server');

function request(port, method, path, headers = {}, body = '') {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, method, path, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, res => {
            let data = ''; res.setEncoding('utf8'); res.on('data', c => data += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject); if (body) req.write(body); req.end();
    });
}

(async () => {
    const saved = [];
    const guildConfig = { welcome_channel_id: null, welcome_message: 'Welcome', welcome_enabled: 0, goodbye_channel_id: null, goodbye_message: 'Bye', goodbye_enabled: 0, log_channel_id: null, starboard_channel_id: null, starboard_threshold: 3, ticket_inactivity_hours: 72, daily_message_goal: 300, staff_activity_enabled: 0, automod_enabled: 0, antispam_enabled: 0, antiraid_enabled: 1, xp_enabled: 0, xp_cooldown: 60000, prefix: null, staff_activity_role_ids: '', ticket_staff_role_ids: '' };
    const db = { guild: () => ({ ...guildConfig }), setGuild: (id, key, value) => { saved.push([id, key, value]); guildConfig[key] = value; return { ...guildConfig }; } };
    const client = { guilds: { cache: new Map([['111111111111111111', { id: '111111111111111111', name: 'Oscar Test Guild' }]]) } };
    let call = 0;
    const fetchImpl = async () => {
        call++;
        const values = [
            { access_token: 'mock-access-token' },
            { id: '222222222222222222', username: 'DashboardTester', global_name: 'Dashboard Tester' },
            [{ id: '111111111111111111', name: 'Oscar Test Guild', permissions: '32' }]
        ];
        return { ok: true, status: 200, json: async () => values[call - 1] };
    };
    const dashboard = createDashboard({ client, db, logger: { info() {}, error() {} }, env: { DASHBOARD_ENABLED: 'true', CLIENT_ID: 'app-id', CLIENT_SECRET: 'app-secret', DASHBOARD_REDIRECT_URI: 'http://127.0.0.1/oauth/callback', DASHBOARD_SESSION_SECRET: 'test-session-secret', NODE_ENV: 'test' }, fetchImpl });
    assert.equal(dashboard.enabled, true);
    const server = http.createServer(async (req, res) => { if (!await dashboard.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
        const login = await request(port, 'GET', '/dashboard/login');
        assert.equal(login.status, 302);
        const authorize = new URL(login.headers.location);
        assert.equal(authorize.searchParams.get('scope'), 'identify guilds');
        const callback = await request(port, 'GET', `/oauth/callback?state=${encodeURIComponent(authorize.searchParams.get('state'))}&code=mock-code`);
        assert.equal(callback.status, 302);
        assert.equal(callback.headers.location, '/dashboard');
        const cookie = callback.headers['set-cookie'][0].split(';')[0];
        const home = await request(port, 'GET', '/dashboard', { Cookie: cookie });
        assert.equal(home.status, 200);
        assert.match(home.body, /Oscar Test Guild/);
        const settings = await request(port, 'GET', '/dashboard/guild?id=111111111111111111&page=welcome', { Cookie: cookie });
        assert.equal(settings.status, 200);
        assert.match(settings.body, /Welcome channel/);
        const csrf = settings.body.match(/name="csrf" value="([^"]+)"/)[1];
        const form = new URLSearchParams({ csrf, guild_id: '111111111111111111', welcome_channel_id: '333333333333333333', welcome_message: 'Hello there', welcome_enabled: '1', goodbye_channel_id: '', goodbye_message: 'Bye', log_channel_id: '', starboard_channel_id: '', starboard_threshold: '5', ticket_inactivity_hours: '72', daily_message_goal: '300', staff_activity_enabled: '0', automod_enabled: '1', antispam_enabled: '1', antiraid_enabled: '1', xp_enabled: '0', xp_cooldown: '60', prefix: '!', staff_activity_role_ids: '', ticket_staff_role_ids: '' }).toString();
        const save = await request(port, 'POST', '/dashboard/save', { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, form);
        assert.equal(save.status, 200);
        assert.match(save.body, /Saved successfully/);
        assert.deepEqual(saved.find(x => x[1] === 'xp_cooldown'), ['111111111111111111', 'xp_cooldown', 60000]);
        assert.ok(saved.some(x => x[1] === 'welcome_channel_id' && x[2] === '333333333333333333'));
        const badCsrf = await request(port, 'POST', '/dashboard/save', { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ csrf: 'bad', guild_id: '111111111111111111' }).toString());
        assert.equal(badCsrf.status, 403);
        const forbidden = await request(port, 'GET', '/dashboard/guild?id=999999999999999999', { Cookie: cookie });
        assert.equal(forbidden.status, 403);
        console.log('Dashboard OAuth, session, guild authorization, CSRF and settings integration passed.');
    } finally {
        dashboard.close();
        await new Promise(resolve => server.close(resolve));
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
