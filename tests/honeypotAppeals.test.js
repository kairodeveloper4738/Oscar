'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-appeals-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;
process.env.OSCAR_SAFETY_DATA_DIR = dir;

const database = require('../services/database');
const tempBans = require('../services/tempBans');
const store = require('../safety/src/utils/store');
const honeypot = require('../safety/src/modules/honeypot');
const appeals = require('../safety/src/modules/honeypot/appeals');
const settings = require('../safety/src/modules/honeypot/settings');

const DAY = 24 * 3600000;
const P = PermissionFlagsBits;

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { process.exitCode = 1; console.error(`  FAIL  ${name}\n        ${error.stack}`); }
}

// A server, an appeals channel, a member's DMs and the calls staff actions make.
function world(guildId, { action = 'timeout', invite = false } = {}) {
    const posts = [];
    const edits = [];
    const dms = [];
    const calls = { timeout: [], unban: [], kick: [] };

    const message = { edit: async p => { edits.push(p); } };
    const appealsChannel = {
        id: 'appeals', isTextBased: () => true,
        send: async p => { posts.push(p); return { id: `msg${posts.length}` }; },
        messages: { fetch: async () => message }
    };
    const member = { id: 'victim', timeout: async (ms, why) => { calls.timeout.push(ms); } };

    const user = { id: 'victim', send: async p => { dms.push(p); } };
    const guild = {
        id: guildId, name: 'Test Guild',
        channels: { cache: new Collection([['appeals', appealsChannel]]) },
        members: {
            me: { id: 'bot' },
            fetch: async id => (id === 'victim' ? member : Promise.reject(new Error('Unknown Member'))),
            unban: async (id, why) => { calls.unban.push(id); },
            ban: async () => {}
        },
        invites: { fetch: async ({ code }) => ({ code, expiresTimestamp: null, maxUses: 0, uses: 0, guild: { id: guildId } }) }
    };
    const client = { guilds: { cache: new Collection([[guildId, guild]]) }, users: { fetch: async id => (id === 'victim' ? user : null) } };
    guild.client = client;

    const s = store.guild(guildId);
    s.honeypotAction = action;
    s.honeypotAppealChannelId = 'appeals';
    if (invite) s.honeypotInvite = { code: 'abc123', url: 'https://discord.gg/abc123', createdByOscar: false, expiresAt: null, maxUses: 0 };

    return { guild, client, posts, edits, dms, calls };
}

function press(w, customId, { userId = 'victim', perms = [], fields = {}, inGuild = true } = {}) {
    const out = { replies: [], updates: [], edits: [], modals: [], deferred: false };
    return {
        out, customId, client: w.client, user: { id: userId },
        guild: inGuild ? w.guild : null,
        memberPermissions: { has: flag => perms.includes(flag) },
        fields: { getTextInputValue: key => fields[key] ?? '' },
        isMessageComponent: () => !Object.keys(fields).length, isFromMessage: () => true,
        reply: async p => { out.replies.push(p); }, update: async p => { out.updates.push(p); },
        deferReply: async () => { out.deferred = true; }, editReply: async p => { out.edits.push(p); },
        showModal: async m => { out.modals.push(m.data.custom_id); }
    };
}

const incident = (w, extra = {}) => appeals.createIncident({
    guildId: w.guild.id, userId: 'victim', action: 'timeout', reasons: ['Link / invite / domain'],
    snapshot: 'hxxp://bad.example', accountCreated: Date.now() - 400 * DAY, ...extra
});

(async () => {
    await test('the warning DM gets an appeal button only when appeals are on and something was done', async () => {
        const w = world('a1');
        assert.ok(appeals.buttonFor('a1', 5, 'timeout').toJSON().components[0].custom_id === 'oscar_ap:open:5');
        assert.strictEqual(appeals.buttonFor('a1', 5, 'delete'), null);

        store.guild('a1').honeypotAppealChannelId = null;
        assert.strictEqual(appeals.buttonFor('a1', 5, 'timeout'), null);
        assert.strictEqual(appeals.enabled('a1'), false);
    });

    await test('a honeypot trigger records an incident and puts the button in the DM', async () => {
        const w = world('a2', { action: 'kick' });
        const sent = [];
        const author = { id: 'victim', tag: 'v#1', createdTimestamp: Date.now() - 100 * DAY, displayAvatarURL: () => 'https://example.test/a.png', send: async p => { sent.push(p); } };
        const msg = {
            id: 'm-a2', guild: w.guild, guildId: 'a2', channelId: 'c', channel: { id: 'c' }, author,
            member: { kick: async () => {}, timeout: async () => {} },
            content: 'https://bad.example', attachments: new Collection(), stickers: new Collection(), delete: async () => {}
        };
        store.guild('a2').honeypotPurgeMinutes = 0;
        w.guild.channels.cache = new Collection([['appeals', w.guild.channels.cache.get('appeals')]]);

        await honeypot.punish(msg, ['Link / invite / domain']);
        const id = sent[0].components[0].toJSON().components[0].custom_id.split(':')[2];
        const saved = appeals.getIncident(Number(id));
        assert.deepStrictEqual([saved.user_id, saved.action, saved.reasons], ['victim', 'kick', 'Link / invite / domain']);
        assert.ok(saved.account_created > 0);
    });

    await test('only the member can appeal, once, within seven days', async () => {
        const w = world('a3');
        const id = incident(w);

        const other = press(w, `oscar_ap:open:${id}`, { userId: 'someone', inGuild: false });
        await appeals.handle(other);
        assert.match(other.out.replies[0].content, /not available/);

        const open = press(w, `oscar_ap:open:${id}`, { inGuild: false });
        await appeals.handle(open);
        assert.deepStrictEqual(open.out.modals, [`oscar_ap:form:${id}`]);

        const old = incident(w, { now: Date.now() - 8 * DAY });
        const late = press(w, `oscar_ap:open:${old}`, { inGuild: false });
        await appeals.handle(late);
        assert.match(late.out.replies[0].content, /7 days/);

        const send = press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'A link was sent from my account', secured: 'New password and 2FA' } });
        await appeals.handle(send);
        assert.match(JSON.stringify(send.out.updates[0]), /Appeal sent/);
        assert.deepStrictEqual(send.out.updates[0].components, []);

        const again = press(w, `oscar_ap:open:${id}`, { inGuild: false });
        await appeals.handle(again);
        assert.match(again.out.replies[0].content, /already sent/);

        store.guild('a3').honeypotAppealChannelId = null;
        const fresh = incident(w);
        const off = press(w, `oscar_ap:open:${fresh}`, { inGuild: false });
        await appeals.handle(off);
        assert.match(off.out.replies[0].content, /turned off/);
    });

    await test('staff get the appeal with the facts and three buttons', async () => {
        const w = world('a4');
        const id = incident(w);
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'Hacked', secured: 'Changed my password' } }));

        const post = w.posts[0];
        const text = JSON.stringify(post.embeds.map(e => e.data));
        assert.match(text, /Honeypot appeal/);
        assert.match(text, /<@victim>/);
        assert.match(text, /Hacked/);
        assert.match(text, /Changed my password/);
        assert.match(text, /hxxp:\/\/bad\.example/);
        const appeal = appeals.appealFor(id);
        assert.deepStrictEqual(post.components[0].toJSON().components.map(c => c.custom_id), [`oscar_ap:ok:${appeal.id}`, `oscar_ap:no:${appeal.id}`, `oscar_ap:q:${appeal.id}`]);
        assert.strictEqual(appeal.message_id, 'msg1');
    });

    await test('approving a timeout removes it, tells the member and closes the appeal', async () => {
        const w = world('a5');
        const id = incident(w);
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'x', secured: 'y' } }));
        const appeal = appeals.appealFor(id);

        const nobody = press(w, `oscar_ap:ok:${appeal.id}`, { userId: 'rando', perms: [] });
        await appeals.handle(nobody);
        assert.match(nobody.out.replies[0].content, /Only staff/);

        const mod = press(w, `oscar_ap:ok:${appeal.id}`, { userId: 'mod', perms: [P.ModerateMembers] });
        await appeals.handle(mod);
        assert.deepStrictEqual(w.calls.timeout, [null]);
        assert.match(mod.out.edits[0], /Approved/);
        assert.match(JSON.stringify(w.dms[0]), /was approved/);
        assert.match(JSON.stringify(w.dms[0]), /timeout was removed/);

        const closed = appeals.getAppeal(appeal.id);
        assert.deepStrictEqual([closed.status, closed.decided_by], ['approved', 'mod']);
        assert.deepStrictEqual(w.edits.at(-1).components, [], 'the buttons are gone');
        assert.match(JSON.stringify(w.edits.at(-1).embeds.map(e => e.data)), /Approved by <@mod>/);

        const twice = press(w, `oscar_ap:ok:${appeal.id}`, { userId: 'mod', perms: [P.ModerateMembers] });
        await appeals.handle(twice);
        assert.match(twice.out.replies[0].content, /already decided/);
    });

    await test('approving a ban needs ban permission, unbans, ends a timed ban and sends the way back in', async () => {
        const w = world('a6', { action: 'ban', invite: true });
        tempBans.add('a6', 'victim', Date.now() + 5 * DAY);
        const id = incident(w, { action: 'ban', banDays: 5 });
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'x', secured: 'y' } }));
        const appeal = appeals.appealFor(id);

        const weak = press(w, `oscar_ap:ok:${appeal.id}`, { userId: 'mod', perms: [P.ModerateMembers] });
        await appeals.handle(weak);
        assert.match(weak.out.replies[0].content, /permission to undo a ban/);
        assert.deepStrictEqual(w.calls.unban, []);

        const strong = press(w, `oscar_ap:ok:${appeal.id}`, { userId: 'admin', perms: [P.ModerateMembers, P.BanMembers] });
        await appeals.handle(strong);
        assert.deepStrictEqual(w.calls.unban, ['victim']);
        assert.strictEqual(tempBans.get('a6', 'victim'), null, 'the timed ban is cancelled too');
        assert.match(JSON.stringify(w.dms[0]), /discord\.gg\/abc123/);
    });

    await test('denying with a reason tells the member, and cannot be done twice', async () => {
        const w = world('a7');
        const id = incident(w);
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'x', secured: 'y' } }));
        const appeal = appeals.appealFor(id);

        const ask = press(w, `oscar_ap:no:${appeal.id}`, { perms: [P.ModerateMembers] });
        await appeals.handle(ask);
        assert.deepStrictEqual(ask.out.modals, [`oscar_ap:nom:${appeal.id}`]);

        const deny = press(w, `oscar_ap:nom:${appeal.id}`, { userId: 'mod', perms: [P.ModerateMembers], fields: { text: 'The link was posted twice.' } });
        await appeals.handle(deny);
        assert.match(JSON.stringify(w.dms[0]), /not approved/);
        assert.match(JSON.stringify(w.dms[0]), /posted twice/);
        assert.strictEqual(appeals.getAppeal(appeal.id).status, 'denied');
        assert.deepStrictEqual(w.calls.timeout, [], 'nothing was undone');

        const again = press(w, `oscar_ap:ok:${appeal.id}`, { perms: [P.ModerateMembers] });
        await appeals.handle(again);
        assert.match(again.out.replies[0].content, /already decided/);
    });

    await test('staff can ask a question and the answer comes back as a reply on the appeal', async () => {
        const w = world('a8');
        const id = incident(w);
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'x', secured: 'y' } }));
        const appeal = appeals.appealFor(id);

        const q = press(w, `oscar_ap:qm:${appeal.id}`, { perms: [P.ModerateMembers], fields: { text: 'Did you click a link?' } });
        await appeals.handle(q);
        assert.match(q.out.replies[0].content, /was sent/);
        assert.match(JSON.stringify(w.dms[0]), /Did you click a link/);
        assert.strictEqual(w.dms[0].components[0].toJSON().components[0].custom_id, `oscar_ap:ans:${appeal.id}`);

        const open = press(w, `oscar_ap:ans:${appeal.id}`, { inGuild: false });
        await appeals.handle(open);
        assert.deepStrictEqual(open.out.modals, [`oscar_ap:am:${appeal.id}`]);

        const answer = press(w, `oscar_ap:am:${appeal.id}`, { inGuild: false, fields: { text: 'Yes, a fake gift link.' } });
        await appeals.handle(answer);
        const reply = w.posts.at(-1);
        assert.match(JSON.stringify(reply.embeds.map(e => e.data)), /fake gift link/);
        assert.strictEqual(reply.reply.messageReference, appeal.message_id);

        const stranger = press(w, `oscar_ap:am:${appeal.id}`, { userId: 'someone', inGuild: false, fields: { text: 'hi' } });
        await appeals.handle(stranger);
        assert.match(stranger.out.replies[0].content, /not available/);
    });

    await test('appeals that nobody decides expire, and old unappealed incidents are cleared', async () => {
        const w = world('a9');
        const id = incident(w);
        await appeals.handle(press(w, `oscar_ap:form:${id}`, { inGuild: false, fields: { what: 'x', secured: 'y' } }));
        const appeal = appeals.appealFor(id);
        const old = incident(w, { now: Date.now() - 40 * DAY });

        await appeals.tick(w.client, Date.now() + 8 * DAY);
        assert.strictEqual(appeals.getAppeal(appeal.id).status, 'expired');
        assert.deepStrictEqual(w.edits.at(-1).components, []);
        assert.strictEqual(appeals.getIncident(old), null, 'an old incident nobody appealed is gone');
        assert.ok(appeals.getIncident(id), 'an incident with an appeal is kept');
    });

    await test('the honeypot settings panel turns appeals on and off, for Manage Server only', async () => {
        const w = world('a10');
        store.guild('a10').honeypotAppealChannelId = null;
        const replies = [];
        const make = (values, perms) => ({
            customId: 'oscar_hp:appeals', guild: w.guild, user: { id: 'admin' }, values,
            memberPermissions: { has: flag => perms.includes(flag) },
            isMessageComponent: () => true, isFromMessage: () => true,
            reply: async p => { replies.push(p.content); }, update: async p => { replies.push(p.content); }
        });

        await settings.handle(make(['appeals'], []));
        assert.match(replies.pop(), /Manage Server/);
        assert.strictEqual(appeals.enabled('a10'), false);

        await settings.handle(make(['appeals'], [P.ManageGuild]));
        assert.strictEqual(appeals.enabled('a10'), true);
        assert.match(replies.pop(), /Appeals are on/);

        await settings.handle(make([], [P.ManageGuild]));
        assert.strictEqual(appeals.enabled('a10'), false);

        const panel = settings.screen(w.guild);
        assert.strictEqual(panel.components.length, 5, 'the panel uses all five rows');
    });

    console.log(`\n${passed} passed`);
})();
