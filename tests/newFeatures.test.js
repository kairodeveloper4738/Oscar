const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-new-features-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const database = require('../services/database');
const leveling = require('../services/leveling');
const birthdays = require('../services/birthdays');
const roleMenus = require('../services/roleMenus');
const warnActions = require('../services/warnActions');
const badWords = require('../services/badWords');
const automod = require('../services/automod');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const roles = ids => new Collection(ids.map(id => [id, { id, editable: true, permissions: { has: () => false } }]));

function memberStub(id, held = []) {
    const cache = new Collection(held.map(r => [r, { id: r }]));
    const log = { added: [], removed: [] };
    return {
        id,
        user: { username: `user${id}` },
        roles: {
            cache,
            add: async value => { for (const r of [].concat(value)) { const rid = r.id ?? r; cache.set(rid, { id: rid }); log.added.push(rid); } },
            remove: async value => { for (const r of [].concat(value)) { const rid = r.id ?? r; cache.delete(rid); log.removed.push(rid); } }
        },
        log
    };
}

(async () => {
    // ---- levels ----
    const G = 'G-levels';
    function chat(member, channelId = 'C1', text = 'hello') {
        const sent = [];
        const guild = { id: G, roles: { cache: roles(['R1', 'R2']) }, channels: { cache: new Collection([['LOG', { send: async p => sent.push(p) }]]) } };
        member.guild = guild;
        return {
            message: {
                guild, member, author: { id: member.id, bot: false }, webhookId: null, content: text,
                attachments: new Collection(), channel: { id: channelId, isThread: () => false, send: async p => sent.push(p) }
            },
            sent
        };
    }

    leveling.setConfig(G, { xp_min: 100, xp_max: 100, cooldown: 60 });
    leveling.addReward(G, 1, 'R1');
    leveling.addReward(G, 2, 'R2');

    await test('a message earns XP, levels up, announces and gives the reward role', async () => {
        const member = memberStub('U1');
        const { message, sent } = chat(member);
        const result = await leveling.handleMessage(message, 1000);
        assert.strictEqual(result.level, 1);
        assert.strictEqual(sent.length, 1);
        assert.ok(sent[0].content.includes('<@U1>') && sent[0].content.includes('level 1'));
        assert.deepStrictEqual(member.log.added, ['R1']);
    });

    await test('the cooldown blocks a second gain and allows one afterwards', async () => {
        const member = memberStub('U1', ['R1']);
        const { message } = chat(member);
        assert.strictEqual(await leveling.handleMessage(message, 30000), null);
        assert.ok(await leveling.handleMessage(message, 62000));
    });

    await test('ignored channels, bots and empty messages give no XP', async () => {
        leveling.toggleIgnored(G, 'QUIET');
        assert.strictEqual(await leveling.handleMessage(chat(memberStub('U2'), 'QUIET').message, 5000), null);
        const bot = chat(memberStub('U3')); bot.message.author.bot = true;
        assert.strictEqual(await leveling.handleMessage(bot.message, 5000), null);
        const empty = chat(memberStub('U4'), 'C1', ''); 
        assert.strictEqual(await leveling.handleMessage(empty.message, 5000), null);
    });

    await test('with keep_roles off only the newest reward role stays', async () => {
        leveling.setConfig(G, { keep_roles: 0 });
        const member = memberStub('U5', ['R1']);
        chat(member);
        await leveling.giveRewards(member, 2, false);
        assert.deepStrictEqual(member.log.added, ['R2']);
        assert.deepStrictEqual(member.log.removed, ['R1']);
    });

    await test('rank position counts members ahead', () => {
        assert.strictEqual(leveling.progress(G, 'U1').rank, 1);
        assert.strictEqual(leveling.progress(G, 'nobody').rank, 2);
    });

    // ---- birthdays ----
    await test('dates are validated and 29 Feb moves to 28 Feb in common years', () => {
        assert.ok(birthdays.validDate(29, 2));
        assert.ok(!birthdays.validDate(30, 2));
        assert.ok(!birthdays.validDate(31, 4));
        assert.ok(birthdays.isBirthday({ day: 29, month: 2 }, 2027, 2, 28));
        assert.ok(!birthdays.isBirthday({ day: 29, month: 2 }, 2028, 2, 28));
        assert.ok(birthdays.isBirthday({ day: 29, month: 2 }, 2028, 2, 29));
    });

    await test('upcoming birthdays are sorted from today', () => {
        const BG = 'G-up';
        birthdays.set(BG, 'A', 15, 3);
        birthdays.set(BG, 'B', 14, 3);
        birthdays.set(BG, 'C', 1, 1);
        const rows = birthdays.upcoming(BG, Date.UTC(2026, 2, 14, 12), 0);
        assert.deepStrictEqual(rows.map(r => [r.user_id, r.in_days]), [['B', 0], ['A', 1], ['C', 293]]);
    });

    await test('a birthday is announced once, the role is given, then removed the next day', async () => {
        const BG = 'G-bday';
        birthdays.set(BG, 'U1', 14, 3);
        birthdays.setConfig(BG, { channel_id: 'CH', role_id: 'BR', utc_offset: 0 });
        const member = memberStub('U1');
        const sent = [];
        const guild = {
            id: BG, name: 'Test Server',
            roles: { cache: new Collection([['BR', { id: 'BR', editable: true }]]) },
            channels: { cache: new Collection([['CH', { send: async p => sent.push(p) }]]) },
            members: { cache: new Collection([['U1', member]]), fetch: async () => null }
        };
        const noon = Date.UTC(2026, 2, 14, 12);
        assert.deepStrictEqual(await birthdays.runGuild(guild, noon), { announced: 1, roles: 1 });
        assert.deepStrictEqual(await birthdays.runGuild(guild, noon + 3600000), { announced: 0, roles: 0 });
        assert.ok(member.roles.cache.has('BR'));
        assert.strictEqual(sent.length, 1);
        await birthdays.runGuild(guild, noon + 24 * 3600000);
        assert.ok(!member.roles.cache.has('BR'));
        assert.strictEqual(sent.length, 1);
    });

    await test('the server time zone decides which day it is', async () => {
        const BG = 'G-zone';
        birthdays.set(BG, 'U1', 15, 3);
        birthdays.setConfig(BG, { channel_id: 'CH', utc_offset: 5 });
        const sent = [];
        const guild = {
            id: BG, name: 'Z', roles: { cache: new Collection() },
            channels: { cache: new Collection([['CH', { send: async p => sent.push(p) }]]) },
            members: { cache: new Collection([['U1', memberStub('U1')]]), fetch: async () => null }
        };
        assert.strictEqual((await birthdays.runGuild(guild, Date.UTC(2026, 2, 14, 20))).announced, 1);
    });

    // ---- tags ----
    const tag = require('../commands/tag');
    function tagCall(sub, values, { staff = true, id = 'U1' } = {}) {
        const out = [];
        return {
            guildId: 'G-tags', user: { id },
            member: { id, permissions: { has: flag => staff && (flag === PermissionFlagsBits.ManageMessages || flag === PermissionFlagsBits.ManageGuild) }, roles: { cache: new Collection() } },
            options: { getSubcommand: () => sub, getString: n => values[n] ?? null },
            reply: async p => out.push(p),
            out
        };
    }

    await test('tags: create, use (with mentions disabled), reject duplicates and bad names', async () => {
        let i = tagCall('create', { name: 'rules', content: 'Be kind @everyone' });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('created'));
        i = tagCall('create', { name: 'rules', content: 'again' });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('already exists'));
        i = tagCall('create', { name: 'Bad Name!', content: 'x' });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('lowercase'));
        i = tagCall('use', { name: 'rules' }, { staff: false });
        await tag.execute(i);
        assert.strictEqual(i.out[0].content, 'Be kind @everyone');
        assert.deepStrictEqual(i.out[0].allowedMentions, { parse: [] });
    });

    await test('tags: members cannot create or edit, authors and staff can', async () => {
        let i = tagCall('create', { name: 'nope', content: 'x' }, { staff: false });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('Manage Messages'));
        i = tagCall('edit', { name: 'rules', content: 'new' }, { staff: false });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('Only the tag author'));
        i = tagCall('edit', { name: 'rules', content: 'new text' });
        await tag.execute(i);
        i = tagCall('use', { name: 'rules' });
        await tag.execute(i);
        assert.strictEqual(i.out[0].content, 'new text');
        i = tagCall('delete', { name: 'rules' });
        await tag.execute(i);
        i = tagCall('use', { name: 'rules' });
        await tag.execute(i);
        assert.ok(i.out[0].content.includes('No tag'));
    });

    // ---- role menus ----
    await test('role menu buttons add, remove and swap roles, and refuse staff roles', async () => {
        const GM = 'G-menu';
        roleMenus.create({ guildId: GM, channelId: 'C', messageId: 'M1', mode: 'single', roleIds: ['RED', 'BLUE', 'MOD'] });
        const mk = (roleId, member) => {
            const out = [];
            const r = id => ({ id, name: id, editable: true, permissions: { has: flag => id === 'MOD' && flag === PermissionFlagsBits.BanMembers } });
            return {
                customId: `oscar_rm:${roleId}`, message: { id: 'M1' }, member,
                guild: { roles: { cache: new Collection(['RED', 'BLUE', 'MOD'].map(id => [id, r(id)])) } },
                reply: async p => out.push(p), out
            };
        };
        const member = memberStub('U1');
        let i = mk('RED', member); await roleMenus.handleButton(i);
        assert.ok(member.roles.cache.has('RED'));
        i = mk('BLUE', member); await roleMenus.handleButton(i);
        assert.ok(member.roles.cache.has('BLUE') && !member.roles.cache.has('RED'));
        i = mk('BLUE', member); await roleMenus.handleButton(i);
        assert.ok(!member.roles.cache.has('BLUE'));
        i = mk('MOD', member); await roleMenus.handleButton(i);
        assert.ok(!member.roles.cache.has('MOD'));
        const stale = mk('RED', member); stale.message.id = 'GONE';
        await roleMenus.handleButton(stale);
        assert.ok(stale.out[0].content.includes('no longer active'));
    });

    // ---- warning actions ----
    await test('warning actions fire at exactly the configured count', async () => {
        const GW = 'G-warn';
        warnActions.set(GW, 3, 'timeout', 60);
        warnActions.set(GW, 5, 'ban', 0);
        const calls = [];
        const guild = { id: GW, client: { user: { id: 'BOT' } }, channels: { cache: new Collection() } };
        const member = {
            id: 'U1', moderatable: true, bannable: true, kickable: true,
            timeout: async ms => calls.push(['timeout', ms]),
            ban: async () => calls.push(['ban'])
        };
        assert.strictEqual(await warnActions.apply(guild, member, 2), null);
        assert.strictEqual(await warnActions.apply(guild, member, 3), 'Timed out for 60 min');
        assert.deepStrictEqual(calls, [['timeout', 3600000]]);
        member.bannable = false;
        assert.ok((await warnActions.apply(guild, member, 5)).includes('skipped'));
        assert.strictEqual(calls.length, 1);
        assert.ok(warnActions.remove(GW, 3));
        assert.strictEqual(await warnActions.apply(guild, member, 3), null);
    });

    // ---- bad words ----
    await test('bad words match whole words only and follow edits', () => {
        const GB = 'G-words';
        assert.strictEqual(badWords.add(GB, 'Ass'), 'added');
        assert.strictEqual(badWords.add(GB, 'ass'), 'exists');
        assert.strictEqual(badWords.add(GB, 'x'), 'length');
        assert.ok(badWords.match(GB, 'you ASS!'));
        assert.ok(!badWords.match(GB, 'a first-class pass'));
        assert.ok(!badWords.match('other-guild', 'ass'));
        badWords.remove(GB, 'ass');
        assert.ok(!badWords.match(GB, 'ass'));
    });

    await test('AutoMod deletes listed words, but never for staff', async () => {
        const GA = 'G-auto';
        badWords.add(GA, 'forbidden');
        const mk = staff => {
            const calls = { deleted: 0 };
            return {
                message: {
                    guild: { id: GA }, author: { id: 'U1', bot: false }, content: 'this is forbidden',
                    member: { permissions: { has: () => staff } },
                    delete: async () => { calls.deleted += 1; }
                },
                calls
            };
        };
        const member = mk(false);
        assert.deepStrictEqual(await automod.handle(member.message), { type: 'filter' });
        assert.strictEqual(member.calls.deleted, 1);
        const mod = mk(true);
        assert.strictEqual(await automod.handle(mod.message), false);
        assert.strictEqual(mod.calls.deleted, 0);
    });

    // ---- commands build ----
    await test('every new command builds valid Discord JSON', () => {
        for (const name of ['rank', 'levels', 'birthday', 'tag', 'rolemenu']) {
            const json = require(`../commands/${name}`).data.toJSON();
            assert.ok(json.name === name && json.description.length <= 100, name);
        }
    });

    console.log(`\n${passed}/${passed} passed`);
    process.exit(0);
})().catch(error => {
    console.error(error);
    process.exit(1);
});
