'use strict';

// Ticket channel names, the counters behind them, and which Discord
// category a ticket opens in.
// Run with: node tests/ticketNaming.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, ChannelType } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-tickets-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;
process.env.TICKET_CATEGORY_ID = '100000000000009999';

const naming = require('../utils/ticketNaming');
const ticketSettings = require('../services/ticketSettings');
const ticketSystem = require('../utils/ticketSystem');
const { CATEGORIES } = require('../commands/ticket');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const ID = n => String(100000000000000000n + BigInt(n));
const ticketsFile = path.join(dir, 'tickets.json');

function fakeGuild(id, { categories = [], failCreate = false } = {}) {
    const created = [];
    const cache = new Collection(categories.map(({ id: categoryId, children = 0 }) => [categoryId, {
        id: categoryId,
        type: ChannelType.GuildCategory,
        children: { cache: new Collection(Array.from({ length: children }, (_, i) => [String(i), {}])) }
    }]));

    return {
        id, name: `Guild ${id}`,
        roles: { everyone: { id: `everyone-${id}` }, cache: new Collection() },
        channels: {
            cache,
            create: async options => {
                if (failCreate) throw new Error('Missing Permissions');
                const channel = { id: ID(500 + created.length), name: options.name, send: async () => ({ id: 'msg', pin: async () => {} }) };
                created.push({ options, channel });
                return channel;
            }
        },
        _created: created
    };
}

(async () => {
    // ---- names ----
    await test('the example from the request: cyberflang-125gs25', () => {
        assert.strictEqual(naming.channelName({ username: 'cyberflang', total: 125, typeKey: 'general_support', typeNumber: 25 }), 'cyberflang-125gs25');
    });

    await test('every ticket type gets a short code made from its name', () => {
        const codes = Object.fromEntries(naming.TICKET_TYPES.map(t => [t.key, naming.defaultCode(t.key)]));
        assert.deepStrictEqual(codes, {
            general_support: 'GS',
            bug_report: 'BR',
            player_report: 'PR',
            appeal: 'AP',
            media_content_creator: 'MCC',
            store_purchases: 'SP',
            other_inquiries: 'OI'
        });
    });

    await test('the four appeal forms count as one Appeal type and every form on the panel has a type', () => {
        for (const key of ['appeal_ingame_ban', 'appeal_ingame_mute', 'appeal_discord_ban', 'appeal_discord_timeout', 'appeal_discord_warn']) {
            assert.strictEqual(naming.typeOf(key), 'appeal', key);
        }

        const known = new Set(naming.TICKET_TYPES.map(t => t.key));
        for (const key of Object.keys(CATEGORIES)) assert.ok(known.has(naming.typeOf(key)), `${key} belongs to a listed type`);
    });

    await test('a custom code replaces the default, and a bad one is ignored', () => {
        assert.strictEqual(naming.channelName({ username: 'ana', total: 3, typeKey: 'bug_report', typeNumber: 1, code: 'BUGS' }), 'ana-3bugs1');
        assert.strictEqual(naming.channelName({ username: 'ana', total: 3, typeKey: 'bug_report', typeNumber: 1, code: 'no way!' }), 'ana-3br1');
        assert.ok(naming.isValidCode('GS') && naming.isValidCode('a1b2') && !naming.isValidCode('G') && !naming.isValidCode('GSGSG') && !naming.isValidCode('G S'));
    });

    await test('usernames are turned into something Discord accepts as a channel name', () => {
        assert.strictEqual(naming.cleanUsername('Cyber.Flang!'), 'cyber-flang');
        assert.strictEqual(naming.cleanUsername('  __ana__  '), 'ana');
        assert.strictEqual(naming.cleanUsername('名前'), 'user');
        assert.strictEqual(naming.cleanUsername(''), 'user');
        assert.ok(naming.channelName({ username: 'x'.repeat(200), total: 99999, typeKey: 'general_support', typeNumber: 99999 }).length <= 100);
    });

    // ---- counters ----
    await test('numbers count every type together and each type on its own, per server', () => {
        const a1 = ticketSystem.reserveNumbers('gA', 'general_support');
        const a2 = ticketSystem.reserveNumbers('gA', 'bug_report');
        const a3 = ticketSystem.reserveNumbers('gA', 'general_support');
        const b1 = ticketSystem.reserveNumbers('gB', 'general_support');

        assert.deepStrictEqual([a1, a2, a3], [{ total: 1, typeNumber: 1 }, { total: 2, typeNumber: 1 }, { total: 3, typeNumber: 2 }]);
        assert.deepStrictEqual(b1, { total: 1, typeNumber: 1 }, 'another server starts from one');
    });

    await test('numbers are handed back when a channel could not be made, but never over a later ticket', () => {
        const first = ticketSystem.reserveNumbers('gC', 'appeal');
        ticketSystem.releaseNumbers('gC', 'appeal', first);
        assert.deepStrictEqual(ticketSystem.reserveNumbers('gC', 'appeal'), { total: 1, typeNumber: 1 });

        const early = ticketSystem.reserveNumbers('gC', 'appeal');
        const late = ticketSystem.reserveNumbers('gC', 'appeal');
        ticketSystem.releaseNumbers('gC', 'appeal', early);
        assert.deepStrictEqual(ticketSystem.reserveNumbers('gC', 'appeal'), { total: late.total + 1, typeNumber: late.typeNumber + 1 });
    });

    await test('a server with tickets from before this change carries on from what it has', () => {
        const data = JSON.parse(fs.readFileSync(ticketsFile, 'utf8'));
        data.tickets = {
            ...data.tickets,
            'OSCAR-9001': { guildId: 'gOld', categoryKey: 'general_support' },
            'OSCAR-9002': { guildId: 'gOld', categoryKey: 'general_support' },
            'OSCAR-9003': { guildId: 'gOld', categoryKey: 'appeal_discord_ban' },
            'OSCAR-9004': { guildId: 'gOther', categoryKey: 'bug_report' }
        };
        fs.writeFileSync(ticketsFile, JSON.stringify(data));

        assert.deepStrictEqual(ticketSystem.reserveNumbers('gOld', 'general_support'), { total: 4, typeNumber: 3 });
        assert.deepStrictEqual(ticketSystem.reserveNumbers('gOld', 'appeal'), { total: 5, typeNumber: 2 });
    });

    // ---- which Discord category ----
    await test('a ticket opens in its type\'s category, then the default, then TICKET_CATEGORY_ID', () => {
        const guild = fakeGuild('gP', { categories: [{ id: ID(1) }, { id: ID(2) }, { id: '100000000000009999' }] });

        assert.strictEqual(ticketSystem.resolveParent(guild, 'bug_report').id, '100000000000009999', 'falls back to TICKET_CATEGORY_ID');

        ticketSettings.set('gP', ticketSettings.DEFAULT_TYPE, { categoryId: ID(2) });
        assert.strictEqual(ticketSystem.resolveParent(guild, 'bug_report').id, ID(2), 'then the server default');

        ticketSettings.set('gP', 'bug_report', { categoryId: ID(1) });
        assert.strictEqual(ticketSystem.resolveParent(guild, 'bug_report').id, ID(1), 'then the type\'s own');
        assert.strictEqual(ticketSystem.resolveParent(guild, 'appeal').id, ID(2), 'other types keep the default');
    });

    await test('a deleted or full category is skipped instead of breaking the ticket', () => {
        const guild = fakeGuild('gQ', { categories: [{ id: ID(3), children: 50 }, { id: ID(4) }] });

        ticketSettings.set('gQ', 'player_report', { categoryId: ID(3) });
        ticketSettings.set('gQ', ticketSettings.DEFAULT_TYPE, { categoryId: ID(4) });
        assert.strictEqual(ticketSystem.resolveParent(guild, 'player_report').id, ID(4), 'a full category');

        ticketSettings.set('gQ', 'player_report', { categoryId: ID(99) });
        assert.strictEqual(ticketSystem.resolveParent(guild, 'player_report').id, ID(4), 'a deleted category');

        const bare = fakeGuild('gR');
        assert.strictEqual(ticketSystem.resolveParent(bare, 'appeal'), null, 'nothing configured and TICKET_CATEGORY_ID missing');
    });

    await test('settings keep the category and the code separately and can be cleared', () => {
        ticketSettings.set('gS', 'general_support', { categoryId: ID(7) });
        ticketSettings.set('gS', 'general_support', { code: 'HELP' });
        assert.deepStrictEqual({ ...ticketSettings.get('gS', 'general_support') }, { category_id: ID(7), code: 'HELP' });

        assert.strictEqual(ticketSettings.clear('gS', 'general_support'), true);
        assert.strictEqual(ticketSettings.get('gS', 'general_support'), null);
        assert.strictEqual(ticketSettings.clear('gS', 'general_support'), false);
    });

    // ---- the whole flow ----
    await test('creating tickets names the channel (with the server number), picks the category and keeps the numbers', async () => {
        const guild = fakeGuild('gT', { categories: [{ id: ID(10) }] });
        ticketSettings.set('gT', 'general_support', { categoryId: ID(10) });

        const user = { id: ID(77), username: 'cyberflang', toString: () => `<@${ID(77)}>` };
        const make = key => ticketSystem.createTicket({ guild, user, categoryKey: key, category: { label: 'x', color: 1 }, answers: {} });

        const first = await make('general_support');
        await make('bug_report');
        const third = await make('general_support');

        assert.deepStrictEqual(guild._created.map(c => c.channel.name), ['cyberflang-1gs1s1', 'cyberflang-2br1s1', 'cyberflang-3gs2s1']);
        assert.strictEqual(guild._created[0].options.parent, ID(10));
        assert.strictEqual(guild._created[1].options.parent, undefined, 'bug reports have no category set here');
        assert.ok(guild._created[0].options.topic.includes(first.ticketId), 'the ticket ID stays in the channel topic');
        assert.deepStrictEqual([third.number, third.typeNumber], [3, 2]);

        const saved = JSON.parse(fs.readFileSync(ticketsFile, 'utf8'));
        assert.ok(saved.tickets[first.ticketId] && saved.tickets[third.ticketId], 'every ticket is saved');
    });

    await test('a failed channel does not use up a number', async () => {
        const guild = fakeGuild('gU', { failCreate: true });
        const user = { id: ID(78), username: 'ana', toString: () => 'ana' };

        await assert.rejects(() => ticketSystem.createTicket({ guild, user, categoryKey: 'bug_report', category: { label: 'x' }, answers: {} }), /Missing Permissions/);

        guild.channels.create = async options => ({ id: ID(600), name: options.name, send: async () => ({ id: 'm', pin: async () => {} }) });
        const ticket = await ticketSystem.createTicket({ guild, user, categoryKey: 'bug_report', category: { label: 'x' }, answers: {} });
        assert.deepStrictEqual([ticket.number, ticket.typeNumber], [1, 1]);
    });

    // ---- the command ----
    await test('/serverconfig ticketcategory sets, shows and clears a type\'s category and code', async () => {
        const command = require('../commands/serverconfig');
        const MessageFlags = require('discord.js').MessageFlags;
        const replies = [];

        const run = options => command.execute({
            guild: { id: 'gV' },
            member: { permissions: { has: () => true }, roles: { cache: new Collection() } },
            user: { id: 'u' },
            options: {
                getSubcommand: () => 'ticketcategory',
                getString: n => options[n] ?? null,
                getChannel: n => options[n] ?? null,
                getBoolean: n => options[n] ?? null
            },
            reply: async p => replies.push(p)
        });

        // the permission gate is covered elsewhere; skip it here
        const guard = require('../utils/commandGuard');
        const original = guard.requireModeration;
        guard.requireModeration = async () => true;

        try {
            await run({ type: 'general_support', category: { id: ID(20), toString: () => `<#${ID(20)}>` }, code: 'gs' });
            assert.deepStrictEqual({ ...ticketSettings.get('gV', 'general_support') }, { category_id: ID(20), code: 'GS' });
            assert.ok(/open in <#/.test(replies.at(-1).content) && replies.at(-1).flags === MessageFlags.Ephemeral);

            await run({ type: 'general_support' });
            assert.ok(replies.at(-1).content.includes(`<#${ID(20)}>`) && replies.at(-1).content.includes('GS'));

            await run({ type: 'bug_report', code: 'x' });
            assert.ok(/2 to 4/.test(replies.at(-1).content));

            await run({ type: 'default', code: 'GS' });
            assert.ok(/one ticket type/.test(replies.at(-1).content));

            await run({ type: 'general_support', reset: true });
            assert.strictEqual(ticketSettings.get('gV', 'general_support'), null);
        } finally {
            guard.requireModeration = original;
        }
    });

    console.log(`\n${passed} passed`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
