'use strict';

// The dashboard pages, saving, the change history with revert, and the overview numbers.
// Run with: node tests/dashboardPages.test.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Collection } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-dashboard-pages-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
require('../services/messageActivity'); // creates the message count table, as it does when the bot starts
const { createDashboard } = require('../dashboard/server');
const views = require('../dashboard/views');

const G = '111111111111111111';
const USER = '222222222222222222';
const CHANNEL = '333333333333333333';
const ROLE_A = '444444444444444441';
const ROLE_B = '444444444444444442';

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

function request(port, method, url, headers = {}, body = '') {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, method, path: url, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, res => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', c => { data += c; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

(async () => {
    const guild = {
        id: G, name: 'Test Guild', memberCount: 120,
        channels: { cache: new Collection([[CHANNEL, { id: CHANNEL, name: 'welcome', type: 0, rawPosition: 1 }], ['555555555555555555', { id: '555555555555555555', name: 'voice', type: 2, rawPosition: 2 }]]) },
        roles: { cache: new Collection([
            [G, { id: G, name: '@everyone', position: 0, managed: false }],
            [ROLE_A, { id: ROLE_A, name: 'Moderator', position: 5, managed: false, color: 0xff0000, hexColor: '#ff0000' }],
            [ROLE_B, { id: ROLE_B, name: 'Helper', position: 3, managed: false, color: 0, hexColor: '#000000' }],
            ['444444444444444443', { id: '444444444444444443', name: 'Some Bot', position: 4, managed: true }]
        ]) },
        members: { cache: new Collection() }
    };
    const client = { guilds: { cache: new Map([[G, guild]]) }, ws: { ping: 42 }, uptime: 3600 * 1000 };

    let call = 0;
    const fetchImpl = async () => {
        const index = call;
        call += 1;
        const values = [{ access_token: 't' }, { id: USER, username: 'dashtester', global_name: 'Dash Tester' }, [{ id: G, name: 'Test Guild', permissions: '32' }]];
        return { ok: true, status: 200, json: async () => values[index] };
    };

    const dashboard = createDashboard({
        client, db: database, logger: { info() {}, error(...a) { console.error(...a); } }, fetchImpl,
        env: { DASHBOARD_ENABLED: 'true', CLIENT_ID: 'id', CLIENT_SECRET: 's', DASHBOARD_REDIRECT_URI: 'http://localhost/oauth/callback', DASHBOARD_SESSION_SECRET: 'x'.repeat(40) }
    });
    const server = http.createServer(async (req, res) => { if (!await dashboard.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const login = await request(port, 'GET', '/dashboard/login');
    const state = new URL(login.headers.location).searchParams.get('state');
    const callback = await request(port, 'GET', `/oauth/callback?state=${state}&code=c`);
    const cookie = callback.headers['set-cookie'][0].split(';')[0];
    const get = url => request(port, 'GET', url, { Cookie: cookie });
    const page = id => get(`/dashboard/guild?id=${G}&page=${id}`);
    const csrfOf = body => body.match(/name="csrf" value="([^"]+)"/)[1];
    const post = (url, fields, extra = {}) => request(port, 'POST', url, { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', ...extra }, fields.toString());

    try {
        await test('every page renders, with the sidebar, and unknown pages are refused', async () => {
            for (const id of Object.keys(views.PAGES)) {
                const response = await page(id);
                assert.strictEqual(response.status, 200, id);
                assert.match(response.body, /Change history/, `${id} has the sidebar`);
                assert.match(response.body, new RegExp(`${id}"( aria-current="page")?>`.replace('"( aria', '"( aria')), id);
            }
            assert.strictEqual((await page('nope')).status, 404);
            assert.strictEqual((await get(`/dashboard/guild?id=999999999999999999&page=welcome`)).status, 403);
        });

        await test('pages only allow scripts and styles from this site, and the files are served', async () => {
            const response = await page('welcome');
            const csp = response.headers['content-security-policy'];
            assert.ok(/script-src 'self'/.test(csp) && /style-src 'self'/.test(csp) && !/unsafe-inline/.test(csp));
            assert.ok(!/<script>|<style|style="/.test(response.body), 'no inline scripts or styles');
            assert.strictEqual(response.headers['x-frame-options'], 'DENY');

            const css = await request(port, 'GET', response.body.match(/href="(\/dashboard\/assets\/dashboard\.css[^"]*)"/)[1]);
            assert.strictEqual(css.status, 200);
            assert.match(css.headers['content-type'], /text\/css/);
            assert.strictEqual((await request(port, 'GET', '/dashboard/assets/..%2fserver.js')).status, 404);
            assert.strictEqual((await request(port, 'GET', '/dashboard/assets/secret.js')).status, 404);
        });

        await test('channels and roles are pickers with real names, bot roles and @everyone are left out', async () => {
            const welcome = await page('welcome');
            assert.match(welcome.body, /<option value="333333333333333333"># welcome<\/option>/);
            assert.ok(!welcome.body.includes('>voice<'), 'voice channels are not offered');

            const staff = await page('staff');
            assert.match(staff.body, /Moderator/);
            assert.match(staff.body, /data-color="#ff0000"/);
            assert.ok(!staff.body.includes('@everyone') && !staff.body.includes('Some Bot'));
        });

        await test('saving a page changes only that page, and answers JSON with what changed', async () => {
            database.setGuild(G, 'automod_enabled', 1);

            const form = await page('welcome');
            const response = await post('/dashboard/save', new URLSearchParams({
                csrf: csrfOf(form.body), guild_id: G, page: 'welcome',
                welcome_enabled: '1', welcome_channel_id: CHANNEL, welcome_message: 'Hi {user}', goodbye_channel_id: ''
            }), { Accept: 'application/json' });

            const data = JSON.parse(response.body);
            assert.deepStrictEqual([response.status, data.ok], [200, true]);
            assert.deepStrictEqual(data.changed.sort(), ['welcome_channel_id', 'welcome_enabled', 'welcome_message']);
            assert.strictEqual(database.guild(G).welcome_channel_id, CHANNEL);
            assert.strictEqual(database.guild(G).automod_enabled, 1, 'a setting on another page was not touched');
        });

        await test('role checkboxes are saved, and unticking all of them clears the list', async () => {
            const csrf = csrfOf((await page('staff')).body);
            const save = fields => post('/dashboard/save', new URLSearchParams([['csrf', csrf], ['guild_id', G], ['page', 'staff'], ['ticket_inactivity_hours', '72'], ['daily_message_goal', '100'], ...fields]), { Accept: 'application/json' });

            assert.strictEqual((await save([['ticket_staff_role_ids__present', '1'], ['ticket_staff_role_ids', ROLE_A], ['ticket_staff_role_ids', ROLE_B]])).status, 200);
            assert.strictEqual(database.guild(G).ticket_staff_role_ids, `${ROLE_A},${ROLE_B}`);

            await save([['ticket_staff_role_ids__present', '1']]);
            assert.strictEqual(database.guild(G).ticket_staff_role_ids, '');
        });

        await test('a bad value is refused with a message and nothing is saved', async () => {
            const csrf = csrfOf((await page('community')).body);
            const response = await post('/dashboard/save', new URLSearchParams({ csrf, guild_id: G, page: 'community', xp_cooldown: '1', starboard_threshold: '5' }), { Accept: 'application/json' });
            const data = JSON.parse(response.body);
            assert.deepStrictEqual([response.status, data.ok], [400, false]);
            assert.match(data.errors[0], /XP cooldown/);
            assert.strictEqual(database.guild(G).starboard_threshold, 3, 'the default is still there');
        });

        await test('saving without the right token, or for another server, is refused', async () => {
            const bad = await post('/dashboard/save', new URLSearchParams({ csrf: 'wrong', guild_id: G, page: 'welcome' }), { Accept: 'application/json' });
            assert.strictEqual(bad.status, 403);
            const csrf = csrfOf((await page('welcome')).body);
            const other = await post('/dashboard/save', new URLSearchParams({ csrf, guild_id: '999999999999999999', page: 'welcome' }), { Accept: 'application/json' });
            assert.strictEqual(other.status, 403);
            const unknown = await post('/dashboard/save', new URLSearchParams({ csrf, guild_id: G, page: 'history' }), { Accept: 'application/json' });
            assert.strictEqual(unknown.status, 400);
        });

        await test('the history lists dashboard changes with who made them, and a change can be reverted', async () => {
            const csrf = csrfOf((await page('welcome')).body);
            await post('/dashboard/save', new URLSearchParams({ csrf, guild_id: G, page: 'welcome', welcome_enabled: '1', welcome_channel_id: CHANNEL, welcome_message: 'Changed text', goodbye_channel_id: '' }), { Accept: 'application/json' });

            const history = await page('history');
            assert.match(history.body, /Welcome text/);
            assert.match(history.body, /dashtester|Dash Tester|Discord user/);
            assert.match(history.body, /Hi \{user\} → <b>Changed text<\/b>/);

            const changeId = database.listSettingChanges(G, { key: 'welcome_message' }).entries[0].id;
            const revert = await post('/dashboard/revert', new URLSearchParams({ csrf: csrfOf(history.body), guild_id: G, change_id: String(changeId) }));
            assert.strictEqual(revert.status, 303);
            assert.match(revert.headers.location, /done=reverted/);
            assert.strictEqual(database.guild(G).welcome_message, 'Hi {user}');

            const after = await get(revert.headers.location);
            assert.match(after.body, /The setting was put back/);
            assert.match(after.body, /Reverted/);

            const again = await post('/dashboard/revert', new URLSearchParams({ csrf: csrfOf(history.body), guild_id: G, change_id: String(changeId) }));
            assert.match(again.headers.location, /done=already_reverted/);
            const nonsense = await post('/dashboard/revert', new URLSearchParams({ csrf: csrfOf(history.body), guild_id: G, change_id: 'abc' }));
            assert.match(nonsense.headers.location, /done=not_found/);
            const bad = await post('/dashboard/revert', new URLSearchParams({ csrf: 'wrong', guild_id: G, change_id: String(changeId) }));
            assert.strictEqual(bad.status, 403);
        });

        await test('the overview numbers are what Oscar recorded, with empty days as zero', async () => {
            const raw = database.db;
            const now = Date.now();
            raw.prepare("INSERT INTO member_joins(guild_id, user_id, joined_at) VALUES(?, ?, ?)").run(G, 'u1', now);
            raw.prepare("INSERT INTO member_joins(guild_id, user_id, joined_at) VALUES(?, ?, ?)").run(G, 'u2', now);
            raw.prepare("INSERT INTO member_joins(guild_id, user_id, joined_at) VALUES(?, ?, ?)").run('other-guild', 'u3', now);
            raw.prepare("INSERT INTO member_joins(guild_id, user_id, joined_at) VALUES(?, ?, ?)").run(G, 'old', now - 40 * 86400000);
            raw.prepare("INSERT INTO member_departures(guild_id, user_id, left_at) VALUES(?, ?, ?)").run(G, 'u9', now);
            raw.prepare("INSERT INTO command_usage(guild_id, command, uses, last_used) VALUES(?, ?, ?, ?)").run(G, 'ping', 7, now);
            raw.prepare("INSERT INTO command_usage(guild_id, command, uses, last_used) VALUES(?, ?, ?, ?)").run(G, 'help', 12, now);
            raw.prepare("INSERT INTO command_usage(guild_id, command, uses, last_used) VALUES(?, ?, ?, ?)").run('other-guild', 'secret', 99, now);
            raw.prepare("INSERT INTO message_activity_daily(guild_id, user_id, date, message_count) VALUES(?, ?, ?, ?)").run(G, 'u1', new Date(now).toISOString().slice(0, 10), 30);
            database.addCase(G, 'victim', 'mod', 'warn', 'being rude', 0);

            const response = await get(`/dashboard/api/overview?id=${G}`);
            assert.strictEqual(response.status, 200);
            const data = JSON.parse(response.body);

            assert.deepStrictEqual([data.server.name, data.server.members, data.bot.ping, data.bot.uptimeSeconds], ['Test Guild', 120, 42, 3600]);
            assert.strictEqual(data.series.days.length, 14);
            assert.deepStrictEqual([data.series.joins.at(-1), data.series.joins.reduce((a, b) => a + b)], [2, 2], 'only this server and only the last 14 days');
            assert.strictEqual(data.series.leaves.at(-1), 1);
            assert.strictEqual(data.series.messages.at(-1), 30);
            assert.strictEqual(data.series.cases.at(-1), 1);
            assert.strictEqual(data.series.joins[0], 0, 'a quiet day is a zero');
            assert.deepStrictEqual(data.commands.map(c => [c.name, c.uses]), [['help', 12], ['ping', 7]], 'another server\'s commands are not shown');
            assert.strictEqual(data.recentCases[0].action, 'warn');
            assert.ok(data.recentChanges.length > 0);
            assert.strictEqual(data.server.online, null, 'online is left out when Discord has not provided it');
            assert.ok(data.modules.find(m => m.key === 'welcome_enabled').enabled);
        });

        await test('the overview data needs a signed-in member who manages that server', async () => {
            const anonymous = await request(port, 'GET', `/dashboard/api/overview?id=${G}`);
            assert.strictEqual(anonymous.status, 401);
            const elsewhere = await get('/dashboard/api/overview?id=999999999999999999');
            assert.strictEqual(elsewhere.status, 403);
        });

        await test('text from members is escaped wherever it is shown', async () => {
            database.setGuild(G, 'prefix', '<b>');
            const general = await page('general');
            assert.ok(!general.body.includes('<b>') && general.body.includes('&lt;b&gt;'));
        });

        await test('the appearance page offers the choices that the script applies', async () => {
            const appearance = await page('appearance');
            for (const name of ['theme', 'accent', 'density', 'motion', 'hour', 'zone']) assert.match(appearance.body, new RegExp(`name="${name}"`), name);
            assert.match(appearance.body, /data-prefs-reset/);
        });

        console.log(`\n${passed} passed`);
    } finally {
        dashboard.close();
        await new Promise(resolve => server.close(resolve));
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
