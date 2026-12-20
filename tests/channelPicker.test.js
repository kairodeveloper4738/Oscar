const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-picker-test-'));

const store = require('../safety/src/utils/store');
store.load();
const command = require('../safety/src/commands/safety');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const guild = { id: 'G1', ownerId: 'U1', name: 'Test', channels: { cache: new Map() } };

function fake(extra = {}) {
    const out = { replies: [], updates: [] };
    return Object.assign({
        guild,
        user: { id: 'U1' },
        memberPermissions: { has: () => true },
        reply(payload) { out.replies.push(payload); return Promise.resolve(); },
        update(payload) { out.updates.push(payload); return Promise.resolve(); },
        out
    }, extra);
}

function slash(sub, values) {
    return fake({
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => sub,
            getString: () => values.string,
            getBoolean: () => values.bool
        }
    });
}

(async () => {
    const json = command.data.toJSON();
    const find = name => json.options.find(o => o.name === name);

    await test('channelallow and exemptchannel no longer take a single channel option', () => {
        assert.deepStrictEqual(find('channelallow').options.map(o => o.name), ['type', 'enabled']);
        assert.deepStrictEqual(find('exemptchannel').options.map(o => o.name), ['action']);
    });

    await test('running channelallow shows a picker that takes up to 25 channels', async () => {
        const i = slash('channelallow', { string: 'links', bool: true });
        await command.execute(i);
        const menu = i.out.replies[0].components[0].components[0].toJSON();
        assert.strictEqual(menu.min_values, 1);
        assert.strictEqual(menu.max_values, 25);
        assert.ok(menu.custom_id.startsWith('oscar_chsel:allow:links:on:'));
    });

    await test('one pick applies the rule to every selected channel', async () => {
        const i = fake({ customId: 'oscar_chsel:allow:links:on:U1', values: ['C1', 'C2', 'C3'] });
        await command.handleChannelSelect(i);
        assert.deepStrictEqual(store.guild('G1').channelAllow, { C1: ['links'], C2: ['links'], C3: ['links'] });
    });

    await test('rules stack per channel and can be removed per channel', async () => {
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:allow:gifs:on:U1', values: ['C1', 'C2'] }));
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:allow:links:off:U1', values: ['C3'] }));
        assert.deepStrictEqual(store.guild('G1').channelAllow, { C1: ['links', 'gifs'], C2: ['links', 'gifs'] });
    });

    await test('"everything" adds all five types and removing it clears the channel', async () => {
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:allow:all:on:U1', values: ['C9'] }));
        assert.strictEqual(store.guild('G1').channelAllow.C9.length, 5);
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:allow:all:off:U1', values: ['C9'] }));
        assert.ok(!('C9' in store.guild('G1').channelAllow));
    });

    await test('exempt channels use the same picker', async () => {
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:exempt:add:U1', values: ['C4', 'C5'] }));
        assert.deepStrictEqual(store.guild('G1').exemptChannelIds, ['C4', 'C5']);
        await command.handleChannelSelect(fake({ customId: 'oscar_chsel:exempt:remove:U1', values: ['C4'] }));
        assert.deepStrictEqual(store.guild('G1').exemptChannelIds, ['C5']);
    });

    await test("someone else's menu and members without Manage Server change nothing", async () => {
        const other = fake({ customId: 'oscar_chsel:allow:links:on:U2', values: ['C7'] });
        await command.handleChannelSelect(other);
        const weak = fake({ customId: 'oscar_chsel:allow:links:on:U1', values: ['C7'], memberPermissions: { has: () => false } });
        await command.handleChannelSelect(weak);
        assert.ok(!('C7' in store.guild('G1').channelAllow));
    });

    console.log(`\n${passed}/${passed} passed`);
    process.exit(0);
})().catch(error => {
    console.error(error);
    process.exit(1);
});
