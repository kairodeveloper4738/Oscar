'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-setup-guide-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

const features = require('../services/features');
const profile = require('../services/serverProfile');
const featureSettings = require('../services/featureSettings');
const setupUI = require('../services/setupUI');
const guideUI = require('../services/guideUI');
const featureStatus = require('../services/featureStatus');
const commandLoader = require('../utils/commandLoader');

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { process.exitCode = 1; console.error(`  FAIL  ${name}\n        ${error.stack}`); }
}

function fakeGuild(id, memberCount, { missing = [] } = {}) {
    return {
        id, name: 'Test Guild', memberCount,
        members: { me: { permissions: { has: flag => !missing.some(name => PermissionFlagsBits[name] === flag) } } },
        channels: { cache: new Collection() }
    };
}

function fakeInteraction(guild, customId, { staff = true, values = [] } = {}) {
    const out = { replies: [], updates: [], edits: [], deferred: false };
    return {
        out, customId, guild, values, inGuild: () => true,
        memberPermissions: { has: flag => staff && flag === PermissionFlagsBits.ManageGuild },
        isMessageComponent: () => true, isFromMessage: () => true,
        reply: async p => { out.replies.push(p); },
        update: async p => { out.updates.push(p); },
        deferUpdate: async () => { out.deferred = true; },
        editReply: async p => { out.edits.push(p); }
    };
}

(async () => {
    await test('the registry has no duplicate ids and every command belongs to exactly one feature', () => {
        const ids = features.FEATURES.map(f => f.id);
        assert.strictEqual(new Set(ids).size, ids.length);
        assert.ok(ids.length <= 24, 'a select menu holds 25 options');

        const owners = new Map();
        for (const f of features.FEATURES) {
            for (const c of f.commands) {
                assert.ok(!owners.has(c), `/${c} is listed under ${owners.get(c)} and ${f.id}`);
                owners.set(c, f.id);
            }
        }

        const main = commandLoader.loadCommands(path.join(__dirname, '..', 'commands')).commands;
        const safety = commandLoader.loadCommands(path.join(__dirname, '..', 'safety', 'src', 'commands')).commands;
        const commands = new Map([...safety, ...main]);
        for (const name of commandLoader.toCommandData(commands).map(c => c.name)) {
            assert.ok(owners.has(name), `/${name} is not in the feature registry`);
        }
        for (const c of owners.keys()) assert.ok(commands.has(c), `the registry lists /${c} but it does not exist`);
    });

    await test('every feature has text that fits in menus and pages', () => {
        for (const f of features.FEATURES) {
            assert.ok(f.name.length <= 100 && f.summary.length > 10, f.id);
            assert.ok(f.guide.what.length <= 1000 && f.guide.how.length >= 1, f.id);
            assert.ok(f.guide.how.join('\n').length <= 1000, `${f.id} how-to is too long for a field`);
            assert.ok(['auto', 'command', 'always'].includes(f.kind), f.id);
            for (const size of features.SIZES) assert.ok('rol'.includes(f.fit[size.id]), `${f.id} ${size.id}`);
            assert.ok(!/—/.test(JSON.stringify(f)), `${f.id} uses an em dash`);
        }
    });

    await test('server size follows the member count, and staff can override it', () => {
        assert.deepStrictEqual([1, 49, 50, 499, 500, 4999, 5000, 3_000_000].map(n => features.sizeFor(n).id),
            ['day-one', 'day-one', 'small', 'small', 'medium', 'medium', 'large', 'large']);

        const guild = fakeGuild('sp1', 4);
        assert.strictEqual(profile.get(guild).size.id, 'day-one');
        profile.setSize('sp1', 'large');
        assert.strictEqual(profile.get(guild).size.id, 'large');
        assert.strictEqual(profile.get(guild).overridden, true);
        profile.setSize('sp1', null);
        assert.strictEqual(profile.get(guild).overridden, false);

        profile.setType('sp1', 'gaming');
        assert.strictEqual(profile.get(guild).type.id, 'gaming');
        profile.setType('sp1', 'nonsense');
        assert.strictEqual(profile.get(guild).type, null);
    });

    await test('recommendations change with the size and the type of server', () => {
        const day = features.recommended('day-one', 'friends').map(f => f.id);
        const large = features.recommended('large', 'support').map(f => f.id);
        assert.ok(!day.includes('tickets') && large.includes('tickets'));
        assert.ok(day.includes('tempchannels') && day.includes('member-space'));
        assert.ok(features.recommended('large', 'gaming').every(f => !f.types.length || f.types.includes('gaming')));
    });

    await test('the wizard needs Manage Server, then walks from type to a suggestion to a summary', async () => {
        const guild = fakeGuild('w1', 12);

        const denied = fakeInteraction(guild, 'oscar_setup:type', { staff: false, values: ['community'] });
        await setupUI.handle(denied);
        assert.match(denied.out.replies[0].content, /Manage Server/);

        const type = fakeInteraction(guild, 'oscar_setup:type', { values: ['friends'] });
        await setupUI.handle(type);
        assert.strictEqual(profile.get(guild).type.id, 'friends');
        const menu = type.out.updates[0].components[0].toJSON().components[0];
        const ticked = menu.options.filter(o => o.default).map(o => o.value);
        assert.ok(ticked.includes('tempchannels') && !ticked.includes('tickets'), 'a friends server does not get tickets suggested');
        assert.ok(menu.options.find(o => o.value === 'tempchannels').description.includes('Set up now'));

        const pick = fakeInteraction(guild, 'oscar_setup:pick', { values: ['member-space', 'safety'] });
        await setupUI.handle(pick);
        assert.deepStrictEqual(featureSettings.get('w1', 'setup', 'selection'), ['member-space', 'safety']);

        const apply = fakeInteraction(guild, 'oscar_setup:apply');
        await setupUI.handle(apply);
        assert.ok(apply.out.deferred, 'acknowledged before doing any work');
        const summary = apply.out.edits[0].embeds[0].data.description;
        assert.match(summary, /Quiet hours and time capsules are on/);
        assert.match(summary, /\*\*Server protection:\*\* run \/safety/);
        assert.strictEqual(profile.get(guild).setupDone, true);
    });

    await test('applying sets up temporary channels once and reports a failure plainly', async () => {
        const ui = require('../services/tempChannelsUI');
        const real = ui.quickSetup;
        const calls = [];

        try {
            ui.quickSetup = async guild => { calls.push(guild.id); return { ok: true, channel: '#create-a-channel' }; };
            const guild = fakeGuild('w2', 30);
            featureSettings.set('w2', 'setup', 'selection', ['tempchannels']);
            const apply = fakeInteraction(guild, 'oscar_setup:apply');
            await setupUI.handle(apply);
            assert.deepStrictEqual(calls, ['w2']);
            assert.match(apply.out.edits[0].embeds[0].data.description, /Members create theirs from #create-a-channel/);

            ui.quickSetup = async () => ({ ok: false, text: 'I need Manage Channels.' });
            const failing = fakeGuild('w3', 30);
            featureSettings.set('w3', 'setup', 'selection', ['tempchannels']);
            const again = fakeInteraction(failing, 'oscar_setup:apply');
            await setupUI.handle(again);
            assert.match(again.out.edits[0].embeds[0].data.description, /\*\*Next\*\*[\s\S]*I need Manage Channels/);
        } finally {
            ui.quickSetup = real;
        }
    });

    await test('the checkup shows the state of every feature and names missing permissions', () => {
        const guild = fakeGuild('c1', 100, { missing: ['ManageRoles', 'BanMembers'] });
        const rows = featureStatus.checkup(guild);
        assert.strictEqual(rows.length, features.FEATURES.length);

        const roles = rows.find(r => r.feature.id === 'roles');
        assert.strictEqual(roles.state, 'on');
        assert.deepStrictEqual(roles.missing, ['ManageRoles']);

        assert.deepStrictEqual(rows.find(r => r.feature.id === 'moderation').missing, ['BanMembers']);

        const text = setupUI.checkupScreen(guild).embeds[0].data.description;
        assert.match(text, /I am missing ManageRoles/);
        assert.match(text, /need attention/);
        assert.ok(text.length < 4000);
    });

    await test('the guide shows members only what is for them and staff everything', () => {
        const member = guideUI.overview(false);
        const staff = guideUI.overview(true);
        const options = view => view.components[0].toJSON().components[0].options.map(o => o.value);

        assert.ok(!options(member).includes('safety') && !options(member).includes('starboard'));
        assert.ok(options(member).includes('member-space') && options(member).includes('tempchannels'));
        assert.strictEqual(options(staff).length, features.FEATURES.length);
        assert.ok(staff.embeds[0].data.description.length < 4096);
    });

    await test('a guide page lists the commands and offers setup only to staff when it can help', async () => {
        const guild = fakeGuild('g1', 30);
        const feature = features.byId('tempchannels');

        const staffPage = guideUI.page(feature, guild, true);
        const buttons = staffPage.components[1].toJSON().components.map(c => c.label);
        assert.deepStrictEqual(buttons, ['Set it up for me', 'All features']);
        assert.ok(staffPage.embeds[0].data.fields.some(f => f.name === 'Commands' && f.value.includes('/tempchannel')));

        const memberPage = guideUI.page(feature, guild, false);
        assert.deepStrictEqual(memberPage.components[1].toJSON().components.map(c => c.label), ['All features']);

        const nothing = guideUI.page(features.byId('moderation'), guild, true);
        assert.deepStrictEqual(nothing.components[1].toJSON().components.map(c => c.label), ['All features'], 'no setup button for something that is always on');
    });

    await test('the guide refuses a staff page for a member and the setup button for a member', async () => {
        const guild = fakeGuild('g2', 30);
        const open = fakeInteraction(guild, 'x', { staff: false });
        await guideUI.open(open, 'safety');
        assert.match(open.out.replies[0].content, /for staff/);

        const setup = fakeInteraction(guild, 'oscar_guide:setup:tempchannels', { staff: false });
        await guideUI.handle(setup);
        assert.match(setup.out.replies[0].content, /Manage Server/);

        const ok = fakeInteraction(guild, 'oscar_guide:pick', { staff: false, values: ['member-space'] });
        await guideUI.handle(ok);
        assert.strictEqual(ok.out.updates[0].embeds[0].data.title, 'Your own space');
    });

    console.log(`\n${passed} passed`);
})();
