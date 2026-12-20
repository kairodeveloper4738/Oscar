'use strict';

// Versioned migrations, the setting change history, and the dashboard rate limits.
// Run with: node tests/foundation.test.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-foundation-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const migrations = require('../services/migrations');
const database = require('../services/database');
const { createLimiter, clientIp } = require('../utils/rateLimit');
const { createDashboard } = require('../dashboard/server');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const G = '111111111111111111';
const actor = { id: '222222222222222222', name: 'Staff Member' };

(async () => {
    // ---- migrations ----
    await test('the database has every numbered step applied, once', () => {
        const rows = database.db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
        assert.deepStrictEqual(rows.map(r => r.version), migrations.MIGRATIONS.map(m => m.version));
        assert.deepStrictEqual(migrations.run(database.db), [], 'running again changes nothing');
    });

    await test('a step that fails is rolled back completely and nothing after it runs', () => {
        const db = new (require('better-sqlite3'))(path.join(dir, 'other.sqlite'));
        const list = [
            { version: 1, name: 'one', up: d => d.exec('CREATE TABLE a(x)') },
            { version: 2, name: 'two', up: d => { d.exec('CREATE TABLE b(x)'); throw new Error('boom'); } },
            { version: 3, name: 'three', up: d => d.exec('CREATE TABLE c(x)') }
        ];

        assert.throws(() => migrations.run(db, list), /Migration 2 \(two\) failed and was rolled back: boom/);

        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
        assert.ok(tables.includes('a') && !tables.includes('b') && !tables.includes('c'));
        assert.deepStrictEqual(db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version), [1]);

        list[1].up = d => d.exec('CREATE TABLE b(x)');
        assert.deepStrictEqual(migrations.run(db, list), [2, 3], 'the next start carries on from step 2');
    });

    await test('step numbers must be unique and in order', () => {
        const db = new (require('better-sqlite3'))(path.join(dir, 'bad.sqlite'));
        assert.throws(() => migrations.run(db, [{ version: 2, name: 'x', up() {} }, { version: 1, name: 'y', up() {} }]), /increasing order/);
    });

    // ---- change history ----
    await test('a changed setting is recorded with the old and new value, and an unchanged one is not', () => {
        database.setGuild(G, 'prefix', '?');
        database.setGuild(G, 'prefix', '?');
        database.setGuild(G, 'prefix', '!');

        const { entries } = database.listSettingChanges(G);
        assert.deepStrictEqual(entries.map(e => [e.key, e.old_value, e.new_value]), [['prefix', '?', '!'], ['prefix', null, '?']]);
    });

    await test('changes carry who made them and where from, and numbers do not turn into false changes', () => {
        database.runAs(actor, 'dashboard', () => {
            database.setGuild(G, 'xp_cooldown', 45000);
            database.setGuild(G, 'xp_cooldown', '45000');
        });

        const [entry, ...rest] = database.listSettingChanges(G, { key: 'xp_cooldown' }).entries;
        assert.deepStrictEqual([entry.actor_id, entry.actor_name, entry.source, entry.new_value], [actor.id, actor.name, 'dashboard', '45000']);
        assert.strictEqual(rest.length, 0, 'the same number written as text is not a change');

        assert.strictEqual(database.listSettingChanges(G).entries.find(e => e.key === 'prefix').source, 'bot');
    });

    await test('saving a blank over a setting that was never filled in is not a change', () => {
        const before = database.listSettingChanges(G, { key: 'goodbye_message' }).entries.length;
        database.setGuild(G, 'goodbye_message', '');
        assert.strictEqual(database.listSettingChanges(G, { key: 'goodbye_message' }).entries.length, before);
    });

    await test('history is kept per server and pages newest first', () => {
        const other = '333333333333333333';
        database.setGuild(other, 'prefix', '$');
        for (let i = 1; i <= 6; i += 1) database.setGuild(G, 'starboard_threshold', i + 1);

        assert.ok(database.listSettingChanges(other).entries.every(e => e.guild_id === other));

        const first = database.listSettingChanges(G, { limit: 4 });
        assert.strictEqual(first.entries.length, 4);
        assert.ok(first.nextBefore);

        const second = database.listSettingChanges(G, { limit: 4, before: first.nextBefore });
        assert.ok(second.entries[0].id < first.entries.at(-1).id, 'the next page carries on after the first');
    });

    await test('a change can be reverted once, and only while the setting is as that change left it', () => {
        database.setGuild(G, 'goodbye_message', 'Bye');
        database.setGuild(G, 'goodbye_message', 'See you');
        const change = database.listSettingChanges(G, { key: 'goodbye_message' }).entries[0];

        const result = database.revertSettingChange(G, change.id, actor);
        assert.deepStrictEqual([result.ok, database.guild(G).goodbye_message], [true, 'Bye']);

        const revertRow = database.listSettingChanges(G, { key: 'goodbye_message' }).entries[0];
        assert.deepStrictEqual([revertRow.source, revertRow.actor_id], ['revert', actor.id], 'the revert is recorded too');
        assert.strictEqual(database.listSettingChanges(G, { key: 'goodbye_message' }).entries.find(e => e.id === change.id).reverted_by, revertRow.id);

        assert.strictEqual(database.revertSettingChange(G, change.id).reason, 'already_reverted');
    });

    await test('a revert refuses to undo a newer edit and unknown changes', () => {
        database.setGuild(G, 'welcome_message', 'One');
        database.setGuild(G, 'welcome_message', 'Two');
        const older = database.listSettingChanges(G, { key: 'welcome_message' }).entries[0];
        database.setGuild(G, 'welcome_message', 'Three');

        assert.strictEqual(database.revertSettingChange(G, older.id).reason, 'changed_since');
        assert.strictEqual(database.guild(G).welcome_message, 'Three');
        assert.strictEqual(database.revertSettingChange(G, 999999).reason, 'not_found');
        assert.strictEqual(database.revertSettingChange('444444444444444444', older.id).reason, 'not_found', 'another server cannot revert it');
    });

    await test('old entries are trimmed to the newest 500 per server', () => {
        const busy = '555555555555555555';
        for (let i = 0; i < 620; i += 1) database.setGuild(busy, 'welcome_message', `m${i}`);
        const count = database.db.prepare('SELECT COUNT(*) AS n FROM config_history WHERE guild_id = ?').get(busy).n;
        assert.ok(count <= 549 && count >= 500, `kept ${count}`);
        assert.strictEqual(database.listSettingChanges(busy).entries[0].new_value, 'm619', 'the newest are kept');
    });

    // ---- rate limiter ----
    await test('the limiter allows up to the maximum in a window, then waits, then resets', () => {
        let time = 1000;
        const limiter = createLimiter({ windowMs: 60000, max: 3, now: () => time });

        assert.deepStrictEqual([1, 2, 3].map(() => limiter.hit('a').allowed), [true, true, true]);
        const blocked = limiter.hit('a');
        assert.deepStrictEqual([blocked.allowed, blocked.retryAfterSeconds], [false, 60]);
        assert.strictEqual(limiter.hit('b').allowed, true, 'another key is separate');

        time += 60001;
        assert.strictEqual(limiter.hit('a').allowed, true);
    });

    await test('the limiter cannot grow without bound', () => {
        const limiter = createLimiter({ windowMs: 60000, max: 1 });
        for (let i = 0; i < 12000; i += 1) limiter.hit(`ip-${i}`);
        assert.ok(limiter.size <= 10001);
    });

    await test('the client address comes from the proxy header only when told to trust it', () => {
        const req = { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, socket: { remoteAddress: '10.0.0.1' } };
        assert.strictEqual(clientIp(req, {}), '10.0.0.1', 'a made-up header is ignored by default');
        assert.strictEqual(clientIp(req, { TRUST_PROXY: 'true' }), '203.0.113.9', 'the proxy\'s own entry is used');
    });

    // ---- dashboard ----
    await test('the dashboard answers 429 with Retry-After for too many sign-in attempts, and attributes saves', async () => {
        const writes = [];
        const fakeDb = {
            guild: () => ({}),
            setGuild: (id, key, value) => writes.push([key, value]),
            runAs: (who, source, fn) => { writes.push(['as', who.id, source]); return fn(); }
        };
        const client = { guilds: { cache: new Map([[G, { id: G, name: 'Guild' }]]) } };
        let call = 0;
        const fetchImpl = async () => {
            const index = call;
            call += 1;
            const values = [{ access_token: 't' }, { id: actor.id, username: 'staff', global_name: 'Staff Member' }, [{ id: G, name: 'Guild', permissions: '32' }]];
            return { ok: true, status: 200, json: async () => values[index] };
        };
        const dashboard = createDashboard({
            client, db: fakeDb, logger: { info() {}, error() {} }, fetchImpl,
            env: { DASHBOARD_ENABLED: 'true', CLIENT_ID: 'id', CLIENT_SECRET: 's', DASHBOARD_REDIRECT_URI: 'http://localhost/oauth/callback', DASHBOARD_SESSION_SECRET: 'x'.repeat(40) }
        });

        const server = http.createServer(async (req, res) => { if (!await dashboard.handle(req, res)) { res.writeHead(404); res.end(); } });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        const get = (p, headers = {}) => new Promise((resolve, reject) => {
            http.get({ hostname: '127.0.0.1', port, path: p, headers }, res => {
                let body = ''; res.on('data', c => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
            }).on('error', reject);
        });

        try {
            const login = await get('/dashboard/login');
            const state = new URL(login.headers.location).searchParams.get('state');
            const callback = await get(`/oauth/callback?state=${state}&code=c`);
            const cookie = callback.headers['set-cookie'][0].split(';')[0];
            const page = await get(`/dashboard/guild?id=${G}`, { Cookie: cookie });
            const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1];

            await new Promise((resolve, reject) => {
                const form = new URLSearchParams({ csrf, guild_id: G, prefix: '!' }).toString();
                const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: '/dashboard/save', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) } }, res => { res.resume(); res.on('end', resolve); });
                req.on('error', reject); req.end(form);
            });
            assert.deepStrictEqual(writes[0], ['as', actor.id, 'dashboard'], 'the save runs as the signed-in user');
            assert.ok(writes.some(w => w[0] === 'prefix' && w[1] === '!'));

            // 2 sign-in requests used so far; the limit is 20 a minute.
            let last;
            for (let i = 0; i < 20; i += 1) last = await get('/dashboard/login');
            assert.strictEqual(last.status, 429);
            assert.ok(Number(last.headers['retry-after']) >= 1);
        } finally {
            server.close();
        }
    });

    console.log(`\n${passed} passed`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
