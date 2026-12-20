'use strict';

// Standalone functional tests for services/welcome.js.
// Run with: node tests/welcome.test.js
//
// Covers: independent welcome/goodbye channels and switches, no module
// gate, single-card messages (no ping, no footer, no unicode emoji, no
// member number), the invite line ("invited by ... their N invites"), the bot
// line ("added by ..."), /welcome preview vs /welcome preview-tracker,
// automatic server name, custom message text, and channel validation.
// Uses a throwaway sqlite file (see OSCAR_TEST_DB_PATH).

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-welcome-test-')), 'test.sqlite');
process.env.OSCAR_TEST_DB_PATH = TEST_DB_PATH;

const welcome = require('../services/welcome');
const db = require('../services/database');

const { MessageFlags } = require('discord.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function fakeChannel(id, { textBased = true, perms = ['ViewChannel', 'SendMessages', 'EmbedLinks'] } = {}) {
    const sent = [];

    return {
        id,
        isTextBased: () => textBased,
        permissionsFor: () => ({
            has: required => (Array.isArray(required) ? required : [required]).every(p => perms.includes(p))
        }),
        send: async payload => {
            sent.push(payload);
            return payload;
        },
        _sent: sent
    };
}

function fakeGuild(id, { channels = {}, name } = {}) {
    return {
        id,
        name: name || `Guild ${id}`,
        memberCount: 322,
        channels: { cache: new Map(Object.entries(channels)) },
        members: { me: {} },
        roles: { cache: new Map() }
    };
}

function fakeMember(guild, userId, { username = 'tester', joinedTimestamp } = {}) {
    const user = {
        id: userId,
        username,
        bot: false,
        createdTimestamp: 1700000000000,
        displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
        toString: () => `<@${userId}>`
    };

    return {
        id: userId,
        guild,
        user,
        joinedTimestamp,
        toString: () => `<@${userId}>`,
        roles: { add: async () => {} }
    };
}

// The card the bot sent: its JSON plus all of its visible text.
function card(payload) {
    const json = payload.components[0].toJSON();
    const texts = [];
    const walk = node => {
        if (node.content) texts.push(node.content);
        (node.components || []).forEach(walk);
        if (node.accessory) walk(node.accessory);
    };
    walk(json);
    return { json, text: texts.join('\n') };
}

function setup(guildId, { welcomeChannel, goodbyeChannel, name } = {}) {
    const channels = {};
    if (welcomeChannel) channels[welcomeChannel.id] = welcomeChannel;
    if (goodbyeChannel) channels[goodbyeChannel.id] = goodbyeChannel;

    if (welcomeChannel) {
        db.setGuild(guildId, 'welcome_channel_id', welcomeChannel.id);
        db.setGuild(guildId, 'welcome_enabled', 1);
    }

    if (goodbyeChannel) {
        db.setGuild(guildId, 'goodbye_channel_id', goodbyeChannel.id);
        db.setGuild(guildId, 'goodbye_enabled', 1);
    }

    return fakeGuild(guildId, { channels, name });
}

// Card lines a server can hide, rename and recolour from the dashboard.
const designs = require('../services/messageDesigns');

function save(guildId, kind, design) {
    const result = designs.save(guildId, kind, design);
    assert.ok(!result.errors, JSON.stringify(result.errors));
}

test('a card keeps every line and its old look until a server changes it', async () => {
    const w = fakeChannel('cw1');
    const guild = setup('card-default', { welcomeChannel: w });
    await welcome.sendJoinMessage(fakeMember(guild, 'u100', { username: 'sam' }), { invite: { inviterId: 'u9', invites: 3, code: 'abc' } });
    const { text, json } = card(w._sent[0]);
    for (const label of ['Member', 'Account created', 'Joined server', 'Invited by', 'Invite code']) assert.ok(text.includes(`**${label}**`), label);
    assert.ok(text.includes('Welcome to Guild card-default'), 'the heading is the same as before');
    assert.ok(text.includes('invited by'), 'and the sentence about the invite');
    assert.equal(json.accent_color, undefined, 'no edge colour unless one is chosen');
});

test('hidden lines disappear, renamed lines use the new name, and the heading and colour follow the design', async () => {
    const w = fakeChannel('cw2');
    const guild = setup('card-custom', { welcomeChannel: w });
    save('card-custom', 'welcome', {
        style: 'card', cardTitle: 'Hello {username}, welcome to {server}', cardColor: '#2563eb', showAvatar: false,
        rows: { member: { show: false }, created: { label: 'Account age' }, invitedBy: { label: 'Brought by' }, inviteSentence: { show: false }, inviteCode: { show: false } }
    });
    await welcome.sendJoinMessage(fakeMember(guild, 'u101', { username: 'sam' }), { invite: { inviterId: 'u9', invites: 3, code: 'abc' } });
    const { text, json } = card(w._sent[0]);
    assert.ok(!text.includes('**Member**'), 'hidden');
    assert.ok(!text.includes('**Account created**'), 'renamed away from the old name');
    assert.ok(text.includes('**Account age**'));
    assert.ok(text.includes('**Brought by**') && !text.includes('**Invited by**'));
    assert.ok(!text.includes('Invite code'), 'hidden');
    assert.ok(!text.includes('You have been invited by'), 'the sentence is hidden too');
    assert.ok(text.includes('Hello sam, welcome to Guild card-custom'));
    assert.equal(json.accent_color, 0x2563eb);
    assert.ok(!JSON.stringify(json).includes('thumbnail'), 'no avatar when it is turned off');
    assert.ok(text.includes('**Joined server**'), 'lines that were not touched stay');
});

test('a goodbye card can hide the roles, the reason and the invite lines', async () => {
    const g = fakeChannel('cg1');
    const guild = setup('card-bye', { goodbyeChannel: g });
    save('card-bye', 'goodbye', { style: 'card', rows: { roles: { show: false }, highestRole: { show: false }, invitedBy: { show: false }, left: { label: 'Gone at' }, timeIn: { show: false }, stayedSentence: { show: false } } });
    const member = fakeMember(guild, 'u102', { username: 'sam', joinedTimestamp: Date.now() - 3 * 86400000 });
    member.roles = { cache: new Map([['r1', { id: 'r1', position: 3 }]]) };
    await welcome.sendLeaveMessage(member, welcome.gatherLeaveInfo(member));
    const { text } = card(g._sent[0]);
    assert.ok(!text.includes('**Roles'), 'roles hidden');
    assert.ok(!text.includes('Highest role'));
    assert.ok(!text.includes('**Invited by**'));
    assert.ok(!text.includes('**Time in server**'));
    assert.ok(!text.includes('They were a member for'), 'the sentence is hidden');
    assert.ok(text.includes('**Gone at**') && !text.includes('**Left server**'));
    assert.ok(text.includes('**Departure**'), 'untouched lines stay');
});

test('a label cannot break the card: markdown and long names are cleaned and unknown lines are dropped', () => {
    const result = designs.save('card-clean', 'welcome', { style: 'card', rows: { member: { label: '**Boss**\n# big `x` ' + 'y'.repeat(80) }, nonsense: { show: false }, created: { show: 'yes' } } });
    assert.ok(!result.errors);
    const rows = designs.get('card-clean', 'welcome').rows;
    assert.deepEqual(Object.keys(rows), ['member'], 'unknown lines and wrong values are not kept');
    assert.ok(!/[*`\n]/.test(rows.member.label), 'no bold, code or line breaks');
    assert.ok(rows.member.label.length <= 40);
    assert.ok(designs.save('card-clean', 'welcome', { style: 'card', cardColor: 'blue' }).errors);
    assert.ok(designs.save('card-clean', 'welcome', { style: 'card', cardTitle: 'x'.repeat(101) }).errors);
});

test('welcome and goodbye post only to their own channels', async () => {
    const w = fakeChannel('w1');
    const g = fakeChannel('g1');
    const guild = setup('a1', { welcomeChannel: w, goodbyeChannel: g });

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), true);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u2')), true);
    assert.strictEqual(w._sent.length, 1);
    assert.strictEqual(g._sent.length, 1);
    assert.ok(!JSON.stringify(w._sent[0].components[0].toJSON()).includes('u2'));
    assert.ok(!JSON.stringify(g._sent[0].components[0].toJSON()).includes('u1'));
});

test('welcome is one card: no ping, no footer, no unicode emoji, no embed', async () => {
    const w = fakeChannel('w2');
    const guild = setup('a2', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'));

    const payload = w._sent[0];
    const { json, text } = card(payload);

    assert.strictEqual(payload.content, undefined, 'no message content above the card');
    assert.strictEqual(payload.embeds, undefined);
    assert.strictEqual(payload.components.length, 1);
    assert.ok(payload.flags & MessageFlags.IsComponentsV2);
    assert.strictEqual(json.accent_color, undefined, 'no accent colour bar');
    assert.ok(!/\p{Extended_Pictographic}/u.test(text), 'no unicode emoji');
    assert.ok(JSON.stringify(json).includes('"divider":true'), 'divider between text and details');
    assert.ok(JSON.stringify(json).includes('cdn.discordapp.com'), 'avatar thumbnail');
});

test('welcome shows member, account age and join time but no member number', async () => {
    const w = fakeChannel('w3');
    const guild = setup('a3', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'));

    const { text } = card(w._sent[0]);
    assert.ok(text.includes('**Member** <@u1> · `u1`'));
    assert.ok(text.includes('**Account created**'));
    assert.ok(text.includes('**Joined server**'));
    assert.ok(!/member number|You are member|#322|322/i.test(text), 'no member counter anywhere');
});

test('welcome shows who invited the member and their invite count', async () => {
    const w = fakeChannel('w3b');
    const guild = setup('a3b', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), {
        invite: { inviterId: '555', invites: 7 }
    });

    const { text } = card(w._sent[0]);
    assert.ok(text.includes("You have been invited by <@555> and it's their 7 invites."));
    // The old tagline is gone and the invite line sits in the intro, above the divider.
    assert.ok(text.indexOf('invited by') < text.indexOf('**Member**'));
});

test('invite line uses the singular for one invite', async () => {
    const w = fakeChannel('w3c');
    const guild = setup('a3c', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), {
        invite: { inviterId: '555', invites: 1 }
    });

    assert.ok(card(w._sent[0]).text.includes("it's their 1 invite."));
});

test('vanity-link joins get their own line and no inviter', async () => {
    const w = fakeChannel('w3d');
    const guild = setup('a3d', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), { invite: { vanity: true } });

    const { text } = card(w._sent[0]);
    assert.ok(text.includes("custom invite link"));
    assert.ok(!text.includes('invited by'));
});

test('when the inviter is unknown the invite line is left out', async () => {
    const w = fakeChannel('w3e');
    const guild = setup('a3e', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), { invite: null });
    await welcome.sendJoinMessage(fakeMember(guild, 'u2'));

    for (const payload of w._sent) {
        assert.ok(!card(payload).text.includes('invited by'));
    }
});

test('welcome card has no footer: the card ends on the details', async () => {
    const w = fakeChannel('w3f');
    const guild = setup('a3f', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), {
        invite: { inviterId: '555', invites: 2 }
    });

    const { json, text } = card(w._sent[0]);
    const last = json.components[json.components.length - 1];
    const text2 = json.components.filter(c => c.type === 10);
    const lastText = text2[text2.length - 1];

    assert.strictEqual(last.type, 10, 'the card ends on the details text');
    assert.ok(lastText.content.includes('**Invite code**') || lastText.content.includes('**Invited by**'));
    assert.ok(!text.includes('-#'), 'no small-print footer text');
    assert.ok(!/Block by Block|playtime/i.test(text), 'old tagline is gone');
});

test('an inviter mention in the card never pings anyone', async () => {
    const w = fakeChannel('w3g');
    const guild = setup('a3g', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'), {
        invite: { inviterId: '555', invites: 2 }
    });

    assert.deepStrictEqual(w._sent[0].allowedMentions, { parse: [] });
});

test('a bot that joins is welcomed with who added it', async () => {
    const w = fakeChannel('w3h');
    const guild = setup('a3h', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'bot1'), { addedBy: '777' });

    const { text } = card(w._sent[0]);
    assert.ok(text.includes('This bot was added by <@777>.'));
    assert.ok(!text.includes('invited by'));
    assert.deepStrictEqual(w._sent[0].allowedMentions, { parse: [] });
});

test('a bot whose adder is unknown gets the plain welcome', async () => {
    const w = fakeChannel('w3i');
    const guild = setup('a3i', { welcomeChannel: w });

    await welcome.sendJoinMessage(fakeMember(guild, 'bot1'), { addedBy: null });

    assert.ok(!card(w._sent[0]).text.includes('added by'));
});

// /welcome preview and /welcome preview-tracker

const greeting = require('../utils/greetingCommand');

function runPreview(guildId, sub, userId = 'admin1') {
    const welcomeCommand = greeting.create('welcome');
    const guild = fakeGuild(guildId);
    const invoker = fakeMember(guild, userId, { username: 'boss' });
    invoker.permissions = { has: () => true };

    let replied;

    const interaction = {
        guild,
        member: invoker,
        options: { getSubcommand: () => sub },
        reply: async payload => { replied = payload; }
    };

    return welcomeCommand.execute(interaction).then(() => {
        assert.ok(replied, 'command replied');
        lastReply = replied;
        return card({ components: [replied.components[0]] }).text;
    });
}

let lastReply;

test('/welcome preview is the plain card with no tracker line', async () => {
    const text = await runPreview('p1', 'preview');

    assert.ok(text.includes('Welcome <@admin1>'));
    assert.ok(!text.includes('invited by'));
    assert.ok(!/member number|You are member/i.test(text));
});

test('/welcome preview-tracker shows the tracker line with you as the inviter', async () => {
    const text = await runPreview('p2', 'preview-tracker', 'admin2');

    assert.ok(text.includes("You have been invited by <@admin2> and it's their 1 invite."));
});

test('/welcome preview-tracker uses your real invite count when you have one', async () => {
    db.recordInviteJoin('p3', 'm1', 'admin3');
    db.recordInviteJoin('p3', 'm2', 'admin3');

    const text = await runPreview('p3', 'preview-tracker', 'admin3');

    assert.ok(text.includes("it's their 2 invites."));
});

test('/welcome preview is private but /welcome preview-tracker is public', async () => {
    await runPreview('p4', 'preview');
    assert.ok(lastReply.flags & MessageFlags.Ephemeral, 'plain preview is only visible to you');

    await runPreview('p4', 'preview-tracker');
    assert.ok(!(lastReply.flags & MessageFlags.Ephemeral), 'tracker test is visible to everyone');
    assert.ok(lastReply.flags & MessageFlags.IsComponentsV2);
    assert.deepStrictEqual(lastReply.allowedMentions, { parse: [] }, 'the inviter mention does not ping');
});

test('only /welcome has preview-tracker; /goodbye does not', () => {
    const names = kind => greeting.create(kind).data.toJSON().options.map(o => o.name);

    assert.ok(names('welcome').includes('preview-tracker'));
    assert.ok(names('welcome').includes('preview'));
    assert.ok(!names('goodbye').includes('preview-tracker'));
});

test('server name defaults to the Discord server name', async () => {
    const w = fakeChannel('w4');
    const guild = setup('a4', { welcomeChannel: w, name: 'Aurora Hub' });

    await welcome.sendJoinMessage(fakeMember(guild, 'u1'));

    const { text } = card(w._sent[0]);
    assert.ok(text.startsWith('## Welcome to Aurora Hub'));
    assert.ok(text.includes('Welcome <@u1> to **Aurora Hub**!'));
});

test('custom welcome text supports {user}, {username} and {server}', async () => {
    const w = fakeChannel('w5');
    const guild = setup('a5', { welcomeChannel: w, name: 'Atlas' });
    db.setGuild('a5', 'welcome_message', 'Hi {username} / {user} / {server}');

    await welcome.sendJoinMessage(fakeMember(guild, 'u7', { username: 'sam' }));

    assert.ok(card(w._sent[0]).text.includes('Hi sam / <@u7> / Atlas'));
});

test('goodbye is one card with no footer or unicode emoji and shows when they joined', async () => {
    const g = fakeChannel('g6');
    const guild = setup('a6', { goodbyeChannel: g });

    await welcome.sendLeaveMessage(fakeMember(guild, 'u3', { joinedTimestamp: 1710000000000 }));

    const payload = g._sent[0];
    const { text } = card(payload);
    assert.strictEqual(payload.content, undefined);
    assert.strictEqual(payload.embeds, undefined);
    assert.ok(text.startsWith('## Goodbye from'));
    assert.ok(text.includes('**Left server**'));
    assert.ok(text.includes('**Joined server**'));
    assert.ok(!/\p{Extended_Pictographic}/u.test(text));
});

test('goodbye copes with a partial member that has no join date', async () => {
    const g = fakeChannel('g7');
    const guild = setup('a7', { goodbyeChannel: g });

    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u3')), true);
    assert.ok(!card(g._sent[0]).text.includes('**Joined server**'));
});

test('no module toggle is needed: setting a channel and the switch is enough', async () => {
    const w = fakeChannel('w8');
    const guild = setup('a8', { welcomeChannel: w });

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), true);
});

test('welcome and goodbye switches are independent', async () => {
    const w = fakeChannel('w9');
    const g = fakeChannel('g9');
    const guild = setup('a9', { welcomeChannel: w, goodbyeChannel: g });

    db.setGuild('a9', 'welcome_enabled', 0);

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), false);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u1')), true);

    db.setGuild('a9', 'welcome_enabled', 1);
    db.setGuild('a9', 'goodbye_enabled', 0);

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), true);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u1')), false);
});

test('nothing is sent when no channel is configured', async () => {
    const guild = fakeGuild('b1');
    db.setGuild('b1', 'welcome_enabled', 1);
    db.setGuild('b1', 'goodbye_enabled', 1);

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), false);
    assert.strictEqual(await welcome.sendLeaveMessage(fakeMember(guild, 'u1')), false);
});

test('changing one channel does not touch the other', () => {
    db.setGuild('b2', 'welcome_channel_id', 'one');
    db.setGuild('b2', 'goodbye_channel_id', 'two');
    db.setGuild('b2', 'welcome_channel_id', 'three');

    assert.strictEqual(db.guild('b2').goodbye_channel_id, 'two');
});

test('resolveChannel rejects unknown, non-text and under-permissioned channels', () => {
    const guild = fakeGuild('b3', {
        channels: {
            voice: fakeChannel('voice', { textBased: false }),
            noembed: fakeChannel('noembed', { perms: ['ViewChannel', 'SendMessages'] })
        }
    });

    assert.strictEqual(welcome.resolveChannel(guild, 'missing', 'welcome'), null);
    assert.strictEqual(welcome.resolveChannel(guild, 'voice', 'welcome'), null);
    assert.strictEqual(welcome.resolveChannel(guild, 'noembed', 'welcome'), null);
});

test('send failures are swallowed and reported as false', async () => {
    const w = fakeChannel('w10');
    w.send = async () => { throw new Error('boom'); };
    const guild = setup('b4', { welcomeChannel: w });

    assert.strictEqual(await welcome.sendJoinMessage(fakeMember(guild, 'u1')), false);
});

(async () => {
    let failed = 0;

    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok  ${name}`);
        } catch (error) {
            failed++;
            console.error(`  FAIL  ${name}\n        ${error.message}`);
        }
    }

    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exitCode = failed ? 1 : 0;
})();
