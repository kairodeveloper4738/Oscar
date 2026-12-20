'use strict';

// Per-server ticket setup: categories, numbering and names, where tickets go,
// and the panel. Everything is read from what the dashboard saved.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-ticket-test-'));
process.env.DATA_DIR = dir;
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');

const { ChannelType } = require('discord.js');
const database = require('../services/database');
const ticketConfig = require('../services/ticketConfig');
const ticketSystem = require('../utils/ticketSystem');
const ticketPanel = require('../utils/ticketPanel');
const ticketNaming = require('../utils/ticketNaming');
const serverNumbers = require('../services/serverNumbers');

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { console.error(`  FAIL  ${name}\n        ${error.stack}`); process.exitCode = 1; }
}

const ids = (() => { let n = 200000000000000000n; return () => String(n++); })();

function fakeGuild(name = 'Test Server', { roles = [], categories = [], textChannels = [] } = {}) {
    const guildId = ids();
    const created = [];
    const cache = new Map();
    for (const id of categories) cache.set(id, { id, name: `cat-${id}`, type: ChannelType.GuildCategory, children: { cache: new Map() } });
    for (const id of textChannels) cache.set(id, { id, name: `text-${id}`, type: ChannelType.GuildText, sent: [], send: async function (p) { this.sent.push(p); return p; } });
    const roleCache = new Map(roles.map(id => [id, { id }]));
    const guild = {
        id: guildId,
        name,
        roles: { everyone: { id: guildId }, cache: roleCache },
        members: { me: {}, fetch: async () => null },
        channels: {
            cache,
            create: async options => {
                const channel = {
                    id: ids(), name: options.name.toLowerCase(), parentId: options.parent || null, type: ChannelType.GuildText, options,
                    send: async () => ({ id: ids(), pin: async () => {}, edit: async () => {} })
                };
                created.push(channel);
                cache.set(channel.id, channel);
                return channel;
            }
        },
        _created: created
    };
    return guild;
}

const user = (username = 'cyberflang') => ({ id: ids(), username, tag: username, toString() { return `<@${this.id}>`; } });
const answers = { subject: 'Help', details: 'Please' };

(async () => {
    // ---- categories ----
    await test('a new server starts with a ready set of categories, all editable', () => {
        const g = fakeGuild();
        const types = ticketConfig.listTypes(g.id);
        assert.ok(types.length >= 4);
        assert.ok(types.every(t => t.enabled && t.tag && t.questions.length));
        assert.strictEqual(types.find(t => t.key === 'general_support').tag, 'GS');
    });

    await test('short codes are made from the name and kept unique', () => {
        assert.strictEqual(ticketConfig.makeTag('General Support'), 'GS');
        assert.strictEqual(ticketConfig.makeTag('Media & Content Creator'), 'MCC');
        assert.strictEqual(ticketConfig.makeTag('Appeal'), 'AP');
        assert.strictEqual(ticketConfig.makeTag('General Support', new Set(['GS'])), 'GS2');
    });

    await test('saving categories replaces the list, validates it and keeps at most five questions', () => {
        const g = fakeGuild();
        const result = ticketConfig.saveTypes(g.id, [
            { label: 'Billing', description: 'Payments', color: '#57F287', questions: Array.from({ length: 8 }, (_, i) => ({ label: `Q${i + 1}` })) },
            { label: 'Partnerships', tag: 'PT', enabled: false, questions: [] }
        ]);
        assert.ok(!result.errors, JSON.stringify(result.errors));
        assert.deepStrictEqual(result.types.map(t => t.label), ['Billing', 'Partnerships']);
        assert.strictEqual(result.types[0].questions.length, ticketConfig.MAX_QUESTIONS);
        assert.strictEqual(result.types[0].tag, 'BI');
        assert.strictEqual(ticketConfig.listTypes(g.id, { enabledOnly: true }).length, 1);
    });

    await test('bad input is refused and nothing is saved', () => {
        const g = fakeGuild();
        const before = ticketConfig.listTypes(g.id).length;
        assert.ok(ticketConfig.saveTypes(g.id, [{ label: '' }]).errors);
        assert.ok(ticketConfig.saveTypes(g.id, [{ label: 'A', tag: 'X' }, { label: 'B', tag: 'X' }]).errors);
        assert.ok(ticketConfig.saveTypes(g.id, [{ label: 'A', color: 'red' }]).errors);
        assert.ok(ticketConfig.saveTypes(g.id, Array.from({ length: 26 }, (_, i) => ({ label: `Cat ${i}`, tag: `C${i}` }))).errors);
        assert.strictEqual(ticketConfig.listTypes(g.id).length, before);
    });

    await test('servers never share ticket setup', () => {
        const a = fakeGuild(); const b = fakeGuild();
        ticketConfig.saveTypes(a.id, [{ label: 'Only Here' }]);
        ticketConfig.updateSettings(a.id, { panel_title: 'A desk', log_channel_id: ids() });
        assert.deepStrictEqual(ticketConfig.listTypes(b.id).map(t => t.key).includes('only_here'), false);
        assert.strictEqual(ticketConfig.getSettings(b.id).panel_title, ticketConfig.DEFAULTS.panel_title);
        assert.strictEqual(ticketConfig.getSettings(b.id).log_channel_id, null);
    });

    await test('settings are validated; a blank value goes back to the default', () => {
        const g = fakeGuild();
        assert.ok(ticketConfig.updateSettings(g.id, { panel_color: 'nope' }).errors);
        assert.ok(ticketConfig.updateSettings(g.id, { panel_image: 'javascript:alert(1)' }).errors);
        assert.ok(ticketConfig.updateSettings(g.id, { max_open: 0 }).errors);
        assert.ok(ticketConfig.updateSettings(g.id, { category_id: 'general' }).errors);
        ticketConfig.updateSettings(g.id, { panel_title: 'Help desk', panel_image: 'https://example.com/banner.png', max_open: 3 });
        assert.strictEqual(ticketConfig.getSettings(g.id).panel_title, 'Help desk');
        assert.strictEqual(ticketConfig.getSettings(g.id).max_open, 3);
        ticketConfig.updateSettings(g.id, { panel_title: '' });
        assert.strictEqual(ticketConfig.getSettings(g.id).panel_title, ticketConfig.DEFAULTS.panel_title);
    });

    // ---- names ----
    await test('ticket names are username, total count, category code, category count and server number', async () => {
        const g = fakeGuild();
        const make = (key) => ticketSystem.createTicket({ guild: g, user: user('cyberflang'), categoryKey: key, category: ticketConfig.getType(g.id, key), answers });
        const n = () => serverNumbers.get(g.id);
        assert.strictEqual((await make('general_support')).ticketId, `cyberflang-1gs1S${n()}`);
        assert.strictEqual((await make('bug_report')).ticketId, `cyberflang-2br1S${n()}`);
        assert.strictEqual((await make('general_support')).ticketId, `cyberflang-3gs2S${n()}`);
    });

    await test('the 125th ticket of a server that is the 25th General Support is cyberflang-125gs25', () => {
        const g = fakeGuild();
        const file = path.join(dir, 'tickets.json');
        const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { tickets: {} };
        data.counters = { ...(data.counters || {}), [g.id]: { total: 124, types: { general_support: 24 } } };
        fs.writeFileSync(file, JSON.stringify(data));
        const reserved = ticketSystem.reserveNumbers(g.id, 'general_support');
        assert.deepStrictEqual(reserved, { total: 125, typeNumber: 25 });
        assert.strictEqual(ticketNaming.channelName({ username: 'cyberflang', total: reserved.total, typeKey: 'general_support', typeNumber: reserved.typeNumber, code: 'GS' }), 'cyberflang-125gs25');
    });

    await test('a category code chosen on the dashboard is used in the ticket name', async () => {
        const g = fakeGuild();
        ticketConfig.saveTypes(g.id, [{ key: 'billing', label: 'Billing', tag: 'PAY', questions: [] }]);
        const ticket = await ticketSystem.createTicket({ guild: g, user: user('ana'), categoryKey: 'billing', category: ticketConfig.getType(g.id, 'billing'), answers: {} });
        assert.strictEqual(ticket.ticketId, `ana-1pay1S${serverNumbers.get(g.id)}`);
    });

    // ---- creating tickets ----
    await test('a ticket channel is named after the member and category and keeps the readable id', async () => {
        const g = fakeGuild('Alpha');
        const type = ticketConfig.getType(g.id, 'general_support');
        const member = user('cyberflang');
        const ticket = await ticketSystem.createTicket({ guild: g, user: member, categoryKey: type.key, category: type, answers });
        const s = serverNumbers.get(g.id);
        assert.strictEqual(ticket.ticketId, `cyberflang-1gs1S${s}`);
        assert.strictEqual(g._created[0].name, `cyberflang-1gs1s${s}`);
        const bug = ticketConfig.getType(g.id, 'bug_report');
        const second = await ticketSystem.createTicket({ guild: g, user: member, categoryKey: bug.key, category: bug, answers });
        assert.strictEqual(second.ticketId, `cyberflang-2br1S${s}`);
    });

    await test('numbers are per server, not shared across servers', async () => {
        const a = fakeGuild('A'); const b = fakeGuild('B');
        const type = ticketConfig.getType(a.id, 'general_support');
        await ticketSystem.createTicket({ guild: a, user: user('ann'), categoryKey: type.key, category: type, answers });
        const t = await ticketSystem.createTicket({ guild: b, user: user('bob'), categoryKey: type.key, category: ticketConfig.getType(b.id, 'general_support'), answers });
        assert.strictEqual(t.ticketId, `bob-1gs1S${serverNumbers.get(b.id)}`);
    });

    await test('a category with its own Discord category uses it, otherwise the server default is used', async () => {
        const catA = ids(); const catB = ids();
        const g = fakeGuild('Gamma', { categories: [catA, catB] });
        ticketConfig.updateSettings(g.id, { category_id: catA });
        ticketConfig.saveTypes(g.id, [
            { key: 'general_support', label: 'General Support', tag: 'GS', questions: [] },
            { key: 'billing', label: 'Billing', tag: 'BL', categoryId: catB, questions: [] }
        ]);
        const general = await ticketSystem.createTicket({ guild: g, user: user('ann'), categoryKey: 'general_support', category: ticketConfig.getType(g.id, 'general_support'), answers: {} });
        const billing = await ticketSystem.createTicket({ guild: g, user: user('ann'), categoryKey: 'billing', category: ticketConfig.getType(g.id, 'billing'), answers: {} });
        assert.strictEqual(g._created[0].parentId, catA, 'falls back to the server default');
        assert.strictEqual(g._created[1].parentId, catB, 'its own category wins');
        assert.ok(general.channelId && billing.channelId);
    });

    await test('a Discord category that was deleted does not break ticket creation', async () => {
        const g = fakeGuild('Delta');
        ticketConfig.updateSettings(g.id, { category_id: ids() });
        const ticket = await ticketSystem.createTicket({ guild: g, user: user('ann'), categoryKey: 'general_support', category: ticketConfig.getType(g.id, 'general_support'), answers });
        assert.ok(ticket.channelId);
        assert.strictEqual(g._created[0].parentId, null);
    });

    await test('staff roles come from the server and its category, and deleted roles are ignored', () => {
        const r1 = ids(); const r2 = ids(); const gone = ids();
        const g = fakeGuild('Epsilon', { roles: [r1, r2] });
        database.setTicketStaffRoleIds(g.id, [r1, gone]);
        ticketConfig.saveTypes(g.id, [{ key: 'billing', label: 'Billing', tag: 'BL', staffRoleIds: [r2], questions: [] }]);
        assert.deepStrictEqual(ticketSystem.getStaffRoleIds(g).sort(), [r1]);
        assert.deepStrictEqual(ticketSystem.getStaffRoleIds(g, 'billing').sort(), [r1, r2].sort());
    });

    await test('how many tickets one member can have open is a per-server setting', () => {
        const g = fakeGuild();
        assert.strictEqual(ticketSystem.getMaxOpen(g.id), 1);
        ticketConfig.updateSettings(g.id, { max_open: 4 });
        assert.strictEqual(ticketSystem.getMaxOpen(g.id), 4);
    });

    await test('ticket logs go to the channel chosen for that server', async () => {
        const logId = ids();
        const g = fakeGuild('Zeta', { textChannels: [logId] });
        ticketConfig.updateSettings(g.id, { log_channel_id: logId });
        await ticketSystem.createTicket({ guild: g, user: user('ann'), categoryKey: 'general_support', category: ticketConfig.getType(g.id, 'general_support'), answers });
        assert.ok(g.channels.cache.get(logId).sent.length >= 1);
    });

    // ---- the panel ----
    await test('the panel uses the server name, colour, images and only the enabled categories', () => {
        const g = fakeGuild('Example Community');
        ticketConfig.updateSettings(g.id, { panel_title: '{guild} Help Desk', panel_color: '#112233', panel_image: 'https://example.com/a.png', panel_thumbnail: 'https://example.com/b.png' });
        ticketConfig.saveTypes(g.id, [{ label: 'On', tag: 'ON', questions: [] }, { label: 'Off', tag: 'OF', enabled: false, questions: [] }]);
        const panel = ticketPanel.buildPanel(g);
        const embed = panel.embeds[0].toJSON();
        assert.strictEqual(embed.title, 'Example Community Help Desk');
        assert.strictEqual(embed.color, 0x112233);
        assert.strictEqual(embed.image.url, 'https://example.com/a.png');
        assert.strictEqual(embed.thumbnail.url, 'https://example.com/b.png');
        assert.deepStrictEqual(panel.types.map(t => t.label), ['On']);
    });

    await test('the panel can be a button or a category menu', () => {
        const g = fakeGuild();
        assert.strictEqual(ticketPanel.buildPanel(g).components[0].components[0].data.custom_id, 'oscar_ticket_panel_open');
        ticketConfig.updateSettings(g.id, { panel_style: 'menu' });
        const menu = ticketPanel.buildPanel(g).components[0].components[0].toJSON();
        assert.strictEqual(menu.custom_id, 'oscar_ticket_category');
        assert.ok(menu.options.length >= 4);
    });

    await test('the panel is posted once and then updated in place', async () => {
        const channelId = ids();
        const sent = []; let edits = 0;
        const channel = {
            id: channelId, name: 'help', type: ChannelType.GuildText,
            permissionsFor: () => ({ has: () => true }),
            messages: { fetch: async () => ({ edit: async () => { edits += 1; return { id: 'm1' }; } }) },
            send: async payload => { sent.push(payload); return { id: ids() }; }
        };
        const g = fakeGuild('Panel Server');
        g.channels.cache.set(channelId, channel);
        g.members.me = {};
        const client = { guilds: { cache: new Map([[g.id, g]]) } };
        const first = await ticketPanel.publish(client, g.id, channelId);
        assert.ok(first.ok && sent.length === 1);
        const again = await ticketPanel.publish(client, g.id, channelId);
        assert.ok(again.ok && sent.length === 1 && edits === 1);
        assert.ok(!(await ticketPanel.publish(client, g.id, ids())).ok, 'an unknown channel is refused');
    });

    console.log(`\n${passed} passed`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the database file locked until the process ends */ }
})();
