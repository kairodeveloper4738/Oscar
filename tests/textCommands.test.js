'use strict';

// Presence, the ! and ? prefixes, /steal, the honeypot pin and command
// registration.
// Run with: node tests/textCommands.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, ActivityType, PermissionFlagsBits, MessageType } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-text-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
const prefixCommands = require('../services/prefixCommands');
const expressions = require('../services/expressions');
const steal = require('../services/steal');
const presence = require('../utils/presence');
const utility = require('../services/utilityInfo');
const commandLoader = require('../utils/commandLoader');
const { pinPanel } = require('../safety/src/modules/honeypot/pin');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const ID = n => String(100000000000000000n + BigInt(n));

function fakeGuild(id, { emojis = [], tier = 0, botCan = true } = {}) {
    const created = [];
    const cache = new Collection(emojis.map(e => [e.id, e]));
    const guild = {
        id, name: `Guild ${id}`, premiumTier: tier, features: [], memberCount: 5,
        emojis: {
            cache,
            create: async ({ attachment, name }) => {
                const emoji = { id: ID(900 + created.length), name, animated: false, attachment };
                created.push(emoji);
                cache.set(emoji.id, emoji);
                return emoji;
            }
        },
        stickers: { cache: new Collection() },
        members: { me: { permissions: { has: () => botCan } }, cache: new Collection(), fetch: async () => null },
        channels: { cache: new Collection() },
        _created: created
    };
    return guild;
}

function fakeMessage({ guild, content, staff = true, canManage = true, authorId = 'u1', reference = null, stickers = [] }) {
    const replies = [];
    return {
        guild, content, id: `m${Math.random()}`,
        author: { id: authorId, bot: false, username: authorId },
        member: {
            id: authorId, user: { id: authorId, tag: `${authorId}#0` },
            permissions: { has: flag => (flag === PermissionFlagsBits.ManageGuildExpressions ? canManage : staff) },
            roles: { cache: new Collection() }
        },
        mentions: { users: new Collection() },
        channel: { id: 'c1', guild, permissionsFor: () => ({ has: () => true }) },
        client: { ws: { ping: 42 }, user: { username: 'Oscar' }, guilds: { cache: new Collection() } },
        reference,
        stickers: new Collection(stickers.map(s => [s.id, s])),
        fetchReference: async () => reference,
        reply: async p => { replies.push(p); return p; },
        _replies: replies
    };
}

(async () => {
    // ---- presence ----
    await test('the status is a custom status that points at real commands', () => {
        const p = presence.buildPresence({}, { servers: 3, members: 1204 }, 0);
        assert.strictEqual(p.status, 'online');
        assert.strictEqual(p.activities[0].type, ActivityType.Custom);
        assert.ok(p.activities[0].state.startsWith('Use /help'));
        assert.ok(!/your communities/i.test(p.activities[0].state));
    });

    await test('the status rotates through several texts and fills in the live numbers', () => {
        const stats = { servers: 3, members: 1204 };
        const states = presence.DEFAULT_STATUSES.map((_, step) => presence.buildPresence({}, stats, step).activities[0].state);

        assert.ok(new Set(states).size >= 4, 'every step says something different');
        assert.ok(states.some(text => text.includes('3 servers')));
        assert.ok(states.some(text => text.includes('1,204 members')));
        assert.strictEqual(presence.buildPresence({}, stats, presence.DEFAULT_STATUSES.length).activities[0].state, states[0], 'it starts over');
        assert.ok(presence.buildPresence({}, { servers: 1, members: 1 }, 1).activities[0].state.includes('1 server'));
        assert.ok(!presence.buildPresence({}, { servers: 1, members: 1 }, 1).activities[0].state.includes('1 servers'));
    });

    await test('the rotation runs on a timer, starts at once and stops when asked', async () => {
        const calls = [];
        const client = {
            user: { setPresence: p => calls.push(p.activities[0].state) },
            guilds: { cache: new Collection([['1', { memberCount: 10 }]]) }
        };

        const stop = presence.start(client, { BOT_ACTIVITY_INTERVAL: '30' });
        assert.strictEqual(calls.length, 1, 'set straight away');
        assert.strictEqual(presence.intervalSeconds({ BOT_ACTIVITY_INTERVAL: '1' }), 30, 'never faster than every 30 seconds');
        assert.strictEqual(presence.intervalSeconds({}), 60);
        stop();

        const pinned = [];
        presence.start({ ...client, user: { setPresence: p => pinned.push(p.activities[0].state) } }, { BOT_ACTIVITY_TEXT: 'Fixed text' })();
        assert.deepStrictEqual(pinned, ['Fixed text'], 'one fixed text means no rotation');
    });

    await test('presence follows BOT_ACTIVITY_* and ignores bad values', () => {
        const watching = presence.buildPresence({ BOT_ACTIVITY_TYPE: 'watching', BOT_ACTIVITY_TEXT: 'the server', BOT_STATUS: 'dnd' });
        assert.deepStrictEqual(watching.activities[0], { name: 'the server', type: ActivityType.Watching });
        assert.strictEqual(watching.status, 'dnd');
        assert.strictEqual(presence.buildPresence({ BOT_STATUS: 'nonsense' }).status, 'online');
        assert.strictEqual(presence.buildPresence({ BOT_ACTIVITY_TEXT: 'x'.repeat(300) }).activities[0].state.length, 128);
    });

    await test('the bot shows normal online and no longer reports a mobile device', () => {
        assert.strictEqual(presence.identifyProperties, undefined);
        assert.strictEqual(presence.buildPresence({}).status, 'online');
        assert.ok(presence.DEFAULT_STATUSES.some(text => text.includes('/birthday')), 'the birthday hint is there');
    });

    await test('the status line mentions the dashboard when one is set', () => {
        const withDashboard = presence.statusTexts({ DASHBOARD_URL: 'https://oscar.example.com/' });
        assert.strictEqual(withDashboard.length, presence.DEFAULT_STATUSES.length + 1);
        assert.ok(withDashboard.at(-1).includes('oscar.example.com') && !withDashboard.at(-1).includes('https://'));
        assert.strictEqual(presence.statusTexts({}).length, presence.DEFAULT_STATUSES.length);
    });

    // ---- prefixes ----
    await test('both ! and ? work by default and ! is the main prefix', async () => {
        const guild = fakeGuild('tp1');
        assert.deepStrictEqual(prefixCommands.getPrefixes('tp1'), ['!', '?']);
        assert.strictEqual(prefixCommands.getPrefix('tp1'), '!');

        for (const text of ['!ping', '?ping']) {
            const message = fakeMessage({ guild, content: text, authorId: `a${text}` });
            assert.strictEqual(await prefixCommands.handle(message), true, text);
        }
    });

    await test('plain chat that starts with ! or ? is left alone', async () => {
        const guild = fakeGuild('tp2');
        for (const text of ['? what time is it', '! wow', '?', '!!!', '?unknowncommand', 'hello']) {
            const message = fakeMessage({ guild, content: text, authorId: `b${text.length}` });
            assert.strictEqual(await prefixCommands.handle(message), false, text);
        }
    });

    await test('a server can switch to ? only, then back to both', async () => {
        const guild = fakeGuild('tp3');
        database.setGuild('tp3', 'prefix', '?');
        assert.strictEqual(prefixCommands.getPrefix('tp3'), '?');
        assert.strictEqual(await prefixCommands.handle(fakeMessage({ guild, content: '!ping', authorId: 'c1' })), false);
        assert.strictEqual(await prefixCommands.handle(fakeMessage({ guild, content: '?ping', authorId: 'c2' })), true);

        database.setGuild('tp3', 'prefix', null);
        assert.strictEqual(await prefixCommands.handle(fakeMessage({ guild, content: '!ping', authorId: 'c3' })), true);
    });

    await test('a stored list such as "!,?" works the same as the defaults', () => {
        database.setGuild('tp4', 'prefix', '?,!');
        assert.deepStrictEqual(prefixCommands.getPrefixes('tp4'), ['?', '!']);
        assert.strictEqual(prefixCommands.getPrefix('tp4'), '?');
        database.setGuild('tp4', 'prefix', null);
    });

    await test('.snipe keeps working for servers on the default prefixes, other commands do not', async () => {
        const guild = fakeGuild('tp5');
        const snipe = fakeMessage({ guild, content: '.snipe', authorId: 'd1' });
        assert.strictEqual(await prefixCommands.handle(snipe), true);
        const ping = fakeMessage({ guild, content: '.ping', authorId: 'd2' });
        assert.strictEqual(await prefixCommands.handle(ping), false);
    });

    await test('help lists staff commands and !steal only for people who can use them', async () => {
        const guild = fakeGuild('tp6');
        const member = fakeMessage({ guild, content: '!help', authorId: 'e1', staff: false, canManage: false });
        await prefixCommands.handle(member);
        const names = member._replies[0].embeds[0].data.fields.map(f => f.name);
        assert.ok(names.includes('General') && names.includes('Members'));
        assert.ok(!names.includes('Staff'));
        const memberEmojis = member._replies[0].embeds[0].data.fields.find(f => f.name === 'Emojis').value;
        assert.ok(memberEmojis.includes('enlarge') && !memberEmojis.includes('steal'));

        const staff = fakeMessage({ guild, content: '?help', authorId: 'e2' });
        await prefixCommands.handle(staff);
        const staffNames = staff._replies[0].embeds[0].data.fields.map(f => f.name);
        assert.ok(staffNames.includes('Staff'));
        assert.ok(staff._replies[0].embeds[0].data.fields.find(f => f.name === 'Emojis').value.includes('steal'));
    });

    await test('staff-only text commands do nothing for members', async () => {
        const guild = fakeGuild('tp7');
        for (const text of ['!ban 100000000000000001', '!kick 100000000000000001', '!purge 5', '!timeout 100000000000000001 10m']) {
            const message = fakeMessage({ guild, content: text, authorId: `f${text.length}`, staff: false, canManage: false });
            assert.strictEqual(await prefixCommands.handle(message), true);
            assert.strictEqual(message._replies.length, 0, text);
        }
    });

    // ---- reading pasted emojis ----
    await test('pasted emojis are parsed once each with their animation flag', () => {
        const found = expressions.parseEmojis(`hi <:wave:${ID(1)}> and <a:dance:${ID(2)}> again <:wave:${ID(1)}> and <:bad:12>`);
        assert.deepStrictEqual(found.map(e => [e.name, e.animated]), [['wave', false], ['dance', true]]);
        assert.ok(expressions.emojiUrl(ID(2), true).includes('.gif'));
        assert.ok(expressions.emojiUrl(ID(1), false).includes('.png'));
    });

    await test('message links, IDs and Discord emoji links are recognised, other links are not', () => {
        assert.deepStrictEqual(expressions.parseMessageRef(`https://discord.com/channels/${ID(1)}/${ID(2)}/${ID(3)}`),
            { guildId: ID(1), channelId: ID(2), messageId: ID(3) });
        assert.strictEqual(expressions.parseMessageRef(ID(3)).messageId, ID(3));
        assert.strictEqual(expressions.parseMessageRef('https://evil.example/channels/1/2/3'), null);
        assert.strictEqual(expressions.parseEmojiLink(`https://cdn.discordapp.com/emojis/${ID(5)}.gif?size=96`).animated, true);
        assert.strictEqual(expressions.parseEmojiLink(`https://evil.example/emojis/${ID(5)}.png`), null);
        assert.strictEqual(expressions.parseEmojiLink(`http://cdn.discordapp.com/emojis/${ID(5)}.png`), null);
    });

    await test('names are cleaned into something Discord accepts', () => {
        assert.strictEqual(expressions.cleanName(':cool emoji!:'), 'cool_emoji');
        assert.strictEqual(expressions.cleanName('x'), 'emoji');
        assert.strictEqual(expressions.cleanName('a'.repeat(50)).length, 32);
    });

    // ---- slots ----
    await test('slot limits follow the boost level and count animated emojis separately', () => {
        const guild = fakeGuild('s1', { tier: 2, emojis: [{ id: ID(1), animated: false }, { id: ID(2), animated: true }, { id: ID(3), animated: true }] });
        const slots = expressions.emojiSlots(guild);
        assert.strictEqual(slots.limit, 150);
        assert.deepStrictEqual([slots.staticUsed, slots.animatedUsed], [1, 2]);
        assert.strictEqual(slots.animatedFree, 148);
    });

    // ---- /steal ----
    await test('/steal refuses members without Manage Expressions', async () => {
        const guild = fakeGuild('st1');
        const member = { id: 'm', user: { tag: 'm#0' }, permissions: { has: () => false }, roles: { cache: new Collection() } };
        const result = await steal.stealEmoji({ guild, client: {}, member, channel: null, source: `<:abc:${ID(1)}>`, name: null });
        assert.ok(/Manage Expressions/.test(result.content));
        assert.strictEqual(guild._created.length, 0);
    });

    await test('/steal tells the member when the bot lacks permission', async () => {
        const guild = fakeGuild('st2', { botCan: false });
        const message = fakeMessage({ guild, content: '' });
        const result = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: `<:abc:${ID(1)}>`, name: null });
        assert.ok(/Create Expressions/.test(result.content));
    });

    await test('/steal says so when there is nothing to copy', async () => {
        const guild = fakeGuild('st3');
        const message = fakeMessage({ guild, content: '' });
        const result = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: 'just words', name: null });
        assert.ok(/could not find a custom emoji/.test(result.content));
    });

    await test('/steal refuses to download from anywhere but Discord', async () => {
        const original = global.fetch;
        let fetched = 0;
        global.fetch = async () => { fetched += 1; throw new Error('should not be called'); };

        try {
            const guild = fakeGuild('st4');
            const message = fakeMessage({ guild, content: '' });
            const result = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: 'https://evil.example/x.png', name: null });
            assert.ok(/could not find a custom emoji/.test(result.content));
            assert.strictEqual(fetched, 0);
        } finally {
            global.fetch = original;
        }
    });

    await test('/steal copies pasted emojis, renames a single one and avoids duplicate names', async () => {
        const original = global.fetch;
        const urls = [];
        global.fetch = async url => {
            urls.push(String(url));
            return { ok: true, headers: { get: () => '4' }, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
        };

        try {
            const guild = fakeGuild('st5', { emojis: [{ id: ID(50), name: 'wave', animated: false }] });
            const message = fakeMessage({ guild, content: '' });

            const one = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: `<:wave:${ID(1)}>`, name: 'party time' });
            assert.strictEqual(guild._created[0].name, 'party_time');
            assert.strictEqual(one.embeds[0].data.title, 'Emoji added');
            assert.ok(urls[0].startsWith('https://cdn.discordapp.com/emojis/'));

            const two = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: `<:wave:${ID(2)}> <a:wave:${ID(3)}>`, name: 'ignored' });
            assert.deepStrictEqual(guild._created.slice(1).map(e => e.name), ['wave_2', 'wave_3']);
            assert.strictEqual(two.embeds[0].data.title, '2 emojis added');
        } finally {
            global.fetch = original;
        }
    });

    await test('/steal stops cleanly when the server is out of slots', async () => {
        const full = Array.from({ length: 50 }, (_, i) => ({ id: ID(1000 + i), name: `e${i}`, animated: false }));
        const guild = fakeGuild('st6', { emojis: full });
        const message = fakeMessage({ guild, content: '' });
        const result = await steal.stealEmoji({ guild, client: {}, member: message.member, channel: null, source: `<:abc:${ID(1)}>`, name: null });
        assert.ok(/no free static emoji slots/i.test(result.content));
        assert.strictEqual(guild._created.length, 0);
    });

    await test('!steal works as a reply and takes a name', async () => {
        const original = global.fetch;
        global.fetch = async () => ({ ok: true, headers: { get: () => '4' }, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer });

        try {
            const guild = fakeGuild('st7');
            const source = { content: `look <:smile:${ID(7)}>`, reactions: { cache: new Collection() }, stickers: new Collection() };
            const message = fakeMessage({ guild, content: '!steal grin', authorId: 'g1', reference: source });
            assert.strictEqual(await prefixCommands.handle(message), true);
            assert.strictEqual(guild._created[0].name, 'grin');
        } finally {
            global.fetch = original;
        }
    });

    await test('!steal does nothing for members without the permission', async () => {
        const guild = fakeGuild('st8');
        const message = fakeMessage({ guild, content: `!steal <:abc:${ID(1)}>`, authorId: 'g2', canManage: false, staff: false });
        await prefixCommands.handle(message);
        assert.strictEqual(message._replies.length, 0);
        assert.strictEqual(guild._created.length, 0);
    });

    await test('stickers that cannot be copied are explained', () => {
        assert.ok(/built-in/.test(expressions.stickerCopyProblem({ guildId: null, type: 1, format: 1 })));
        assert.ok(/Lottie/.test(expressions.stickerCopyProblem({ guildId: ID(1), type: 2, format: 3 })));
        assert.ok(/GIF/.test(expressions.stickerCopyProblem({ guildId: ID(1), type: 2, format: 4 })));
        assert.strictEqual(expressions.stickerCopyProblem({ guildId: ID(1), type: 2, format: 1 }), null);
    });

    // ---- honeypot panel pin ----
    await test('the honeypot panel is pinned and the pin notice is removed', async () => {
        const events = [];
        const notice = { type: MessageType.ChannelPinnedMessage, reference: { messageId: 'panel' }, deletable: true, delete: async () => events.push('notice deleted') };
        const panel = {
            id: 'panel', pinned: false,
            guild: { members: { me: {} } },
            channel: {
                permissionsFor: () => ({ has: () => true }),
                messages: { fetch: async () => new Collection([['n', notice]]) }
            },
            pin: async () => events.push('pinned')
        };

        assert.deepStrictEqual(await pinPanel(panel), { ok: true });
        assert.deepStrictEqual(events, ['pinned', 'notice deleted']);
    });

    await test('an already pinned panel is left alone and pin problems are explained', async () => {
        assert.deepStrictEqual(await pinPanel({ pinned: true, pin: async () => assert.fail('should not pin') }), { ok: true, already: true });

        const noPerms = { pinned: false, guild: { members: { me: {} } }, channel: { permissionsFor: () => ({ has: () => false }) }, pin: async () => {} };
        assert.ok(/Pin Messages/.test((await pinPanel(noPerms)).reason));

        const full = { pinned: false, guild: { members: { me: {} } }, channel: { permissionsFor: () => ({ has: () => true }) }, pin: async () => { throw Object.assign(new Error('x'), { code: 30003 }); } };
        assert.ok(/50 pinned/.test((await pinPanel(full)).reason));

        assert.strictEqual((await pinPanel(null)).ok, false);
    });

    // ---- registration ----
    await test('only /steal and /emoji are new slash commands, and the total stays inside the budget', () => {
        const main = commandLoader.loadCommands(path.join(__dirname, '..', 'commands'), { onInfo() {}, onWarn() {}, onError() {} }).commands;
        const safety = commandLoader.loadCommands(path.join(__dirname, '..', 'safety', 'src', 'commands'), { onInfo() {}, onWarn() {}, onError() {} }).commands;
        const sent = commandLoader.toCommandData(new Map([...safety, ...main])).map(c => c.name);

        for (const name of ['steal', 'emoji']) assert.ok(sent.includes(name), `${name} is registered`);
        for (const name of ['prefix', 'serverconfig', 'ticket-panel', 'ticket-panel-edit', 'ticket-panel-reset']) assert.ok(!sent.includes(name), `${name} is set on the dashboard instead`);
        for (const name of ['botinfo', 'invite', 'firstmessage', 'inrole']) assert.ok(!sent.includes(name), `${name} is a text command only`);
        assert.ok(sent.length <= 95, `${sent.length} commands`);
    });

    await test('the new slash commands have valid, short definitions', () => {
        for (const name of ['steal', 'emoji']) {
            const json = require(`../commands/${name}`).data.toJSON();
            assert.ok(json.description.length <= 100, name);
            for (const option of json.options ?? []) {
                assert.ok(option.description.length <= 100, `${name}.${option.name}`);
                for (const inner of option.options ?? []) assert.ok(inner.description.length <= 100, `${name}.${option.name}.${inner.name}`);
            }
        }
    });

    // ---- small lookups ----
    await test('!inrole finds a role by mention, ID or name and !firstmessage reads the oldest message', async () => {
        const role = { id: ID(70), name: 'Moderator', color: 0, members: new Collection([['1', { displayName: 'Ana', toString: () => '<@1>' }]]) };
        const guild = fakeGuild('ut1');
        guild.id = 'ut1';
        guild.roles = { cache: new Collection([[role.id, role]]) };
        guild.members.fetch = async () => null;

        assert.strictEqual(utility.findRole(guild, `<@&${role.id}>`), role);
        assert.strictEqual(utility.findRole(guild, role.id), role);
        assert.strictEqual(utility.findRole(guild, '@moderator'), role);
        assert.strictEqual(utility.findRole(guild, 'nobody'), null);

        const inrole = fakeMessage({ guild, content: '!inrole moderator', authorId: 'h1' });
        inrole.mentions.roles = new Collection();
        await prefixCommands.handle(inrole);
        assert.ok(/Moderator \(1\)/.test(inrole._replies[0].embeds[0].data.title));

        const oldest = { content: 'hello', url: 'https://x/y', author: 'Ana', createdTimestamp: 1000, channel: { name: 'general' } };
        assert.strictEqual(await utility.findFirstMessage({ messages: { fetch: async () => new Collection([['1', oldest]]) } }), oldest);
        assert.ok(utility.firstMessageEmbed(oldest).data.description.includes('hello'));
    });

    console.log(`\n${passed} passed`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
