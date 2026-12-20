'use strict';

// Ticket IDs like cyberflang-3gs2S1, server numbers, and the closing DM.
// Run with: node tests/ticketIds.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection, ChannelType } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-ticket-ids-'));
process.env.OSCAR_TEST_DB_PATH = path.join(dir, 'test.sqlite');
process.env.DATA_DIR = dir;

// The transcript builder talks to Discord, so a plain stand-in is used here.
const transcriptPath = require.resolve('../utils/transcriptService');
require.cache[transcriptPath] = {
    id: transcriptPath, filename: transcriptPath, loaded: true,
    exports: {
        createTranscriptBundle: async () => ({
            data: { stats: { messages: 4, attachments: 0, uniqueUsers: 1 }, duration: '33s' },
            dmAttachment: { name: 'transcript.zip' },
            attachments: [{ name: 'transcript.zip' }]
        })
    }
};

const naming = require('../utils/ticketNaming');
const serverNumbers = require('../services/serverNumbers');
const panelStore = require('../utils/panelStore');
const ticketSystem = require('../utils/ticketSystem');
const ticketFeedback = require('../services/ticketFeedback');

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
}

const ID = n => String(100000000000000000n + BigInt(n));

function fakeGuild(id, { members = {}, users = {} } = {}) {
    const created = [];
    return {
        id, name: `Guild ${id}`,
        roles: { everyone: { id: `everyone-${id}` }, cache: new Collection() },
        channels: {
            cache: new Collection(),
            create: async options => {
                const channel = { id: ID(900 + created.length), name: options.name, send: async () => ({ id: 'msg', pin: async () => {} }) };
                created.push({ options, channel });
                return channel;
            }
        },
        members: { fetch: async userId => { if (!members[userId]) throw new Error('Unknown Member'); return members[userId]; } },
        client: { users: { fetch: async userId => { if (!users[userId]) throw new Error('Unknown User'); return users[userId]; } } },
        _created: created
    };
}

(async () => {
    // ---- the ID ----
    await test('the example from the request: cyberflang-3gs2S1, and the channel is the same text in lowercase', () => {
        const options = { username: 'cyberflang', total: 3, typeKey: 'general_support', typeNumber: 2, serverNumber: 1 };
        assert.strictEqual(naming.ticketId(options), 'cyberflang-3gs2S1');
        assert.strictEqual(naming.channelName(options), 'cyberflang-3gs2s1');
    });

    await test('a long username is shortened and the numbers and server number are never cut off', () => {
        const id = naming.ticketId({ username: 'x'.repeat(200), total: 99999, typeKey: 'media_content_creator', typeNumber: 99999, serverNumber: 120 });
        assert.ok(id.endsWith('99999mcc99999S120'), id);
        assert.ok(`${ticketFeedback.PREFIX}${id}:5`.length <= 100, 'fits in a button ID');
    });

    await test('without a server number the ID has no S part', () => {
        assert.strictEqual(naming.ticketId({ username: 'ana', total: 1, typeKey: 'bug_report', typeNumber: 1 }), 'ana-1br1');
    });

    // ---- server numbers ----
    await test('a server has no number until it posts a ticket panel, then it gets the next one', () => {
        assert.strictEqual(serverNumbers.get('gOne'), null);
        assert.strictEqual(serverNumbers.get('gTwo'), null);

        panelStore.setPanelMessage('gOne', 'c1', 'm1');
        assert.strictEqual(serverNumbers.get('gOne'), 1);
        assert.strictEqual(serverNumbers.get('gTwo'), null, 'a server that has not posted a panel still has none');

        panelStore.setPanelMessage('gTwo', 'c2', 'm2');
        assert.strictEqual(serverNumbers.get('gTwo'), 2);
    });

    await test('posting the panel again keeps the number, and a number is never reused', () => {
        panelStore.setPanelMessage('gOne', 'c9', 'm9');
        assert.strictEqual(serverNumbers.get('gOne'), 1);
        assert.strictEqual(serverNumbers.assign('gThree'), 3);
        assert.strictEqual(serverNumbers.assign('gThree'), 3);
    });

    await test('servers that already had a panel are numbered with the configured ones first, then oldest first', () => {
        const numbered = serverNumbers.backfill(['gB', 'gA', 'gHome', 'gOne', 'gC'], {
            preferred: ['gHome'],
            firstTicketAt: { gA: '2026-02-01', gB: '2026-01-01' }
        });
        assert.deepStrictEqual(numbered, ['gHome', 'gB', 'gA', 'gC'], 'gOne already had a number');
        assert.deepStrictEqual(['gHome', 'gB', 'gA', 'gC'].map(serverNumbers.get), [4, 5, 6, 7]);
    });

    // ---- creating tickets ----
    await test('the saved ticket, its channel and its topic all use the ID', async () => {
        panelStore.setPanelMessage('gMine', 'c', 'm');
        const mine = serverNumbers.get('gMine');

        const guild = fakeGuild('gMine');
        const user = { id: ID(1), username: 'cyberflang', toString: () => `<@${ID(1)}>` };
        const make = key => ticketSystem.createTicket({ guild, user, categoryKey: key, category: { label: 'x' }, answers: {} });

        await make('general_support');
        await make('bug_report');
        const third = await make('general_support');

        assert.strictEqual(third.ticketId, `cyberflang-3gs2S${mine}`);
        assert.strictEqual(guild._created[2].channel.name, `cyberflang-3gs2s${mine}`);
        assert.ok(guild._created[2].options.topic.includes(third.ticketId));
        assert.strictEqual(third.serverNumber, mine);

        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8'));
        assert.ok(saved.tickets[third.ticketId], 'saved under the same ID');
    });

    await test('another server counts from one again and carries its own S number', async () => {
        const guild = fakeGuild('gTwo');
        const user = { id: ID(2), username: 'ana', toString: () => 'ana' };
        const ticket = await ticketSystem.createTicket({ guild, user, categoryKey: 'player_report', category: { label: 'x' }, answers: {} });
        assert.strictEqual(ticket.ticketId, 'ana-1pr1S2');
    });

    await test('a server whose panel was posted before server numbers existed is numbered on its first ticket', async () => {
        const guild = fakeGuild('gLate');
        assert.strictEqual(serverNumbers.get('gLate'), null);
        const user = { id: ID(3), username: 'bo', toString: () => 'bo' };
        const ticket = await ticketSystem.createTicket({ guild, user, categoryKey: 'appeal_discord_ban', category: { label: 'x' }, answers: {} });
        assert.strictEqual(ticket.ticketId, `bo-1ap1S${serverNumbers.get('gLate')}`);
    });

    // ---- the closing DM ----
    function closingSetup({ ownerInServer = true, dmWorks = true } = {}) {
        const dms = [];
        const owner = { id: ID(50), tag: 'owner#0', send: async payload => { if (!dmWorks) throw new Error('Cannot send messages to this user'); dms.push(payload); return {}; } };
        const staff = { id: ID(51), tag: 'staff#0' };
        const guild = fakeGuild('gTwo', { members: ownerInServer ? { [owner.id]: { id: owner.id, user: owner } } : {}, users: { [owner.id]: owner } });
        guild.client.user = { id: 'bot' };

        const sent = [];
        const channel = {
            guild, client: guild.client, id: ID(700),
            permissionOverwrites: { edit: async () => {} },
            messages: { fetch: async () => { throw new Error('none'); } },
            send: async payload => { sent.push(payload); return {}; }
        };

        return { dms, sent, owner, staff, guild, channel };
    }

    async function openTicket({ guild, owner }) {
        return ticketSystem.createTicket({ guild, user: { id: owner.id, username: 'cyberflang', toString: () => `<@${owner.id}>` }, categoryKey: 'general_support', category: { label: 'General Support' }, answers: {} });
    }

    await test('the closing DM shows the real ticket ID once, who closed it and the closing note', async () => {
        const s = closingSetup();
        const ticket = await openTicket(s);
        s.channel.client.users.fetch = async () => s.owner;
        await ticketSystem.closeTicketFlow(s.channel, ticket, s.staff, 'test');

        const embed = s.dms[0].embeds[0].toJSON();
        assert.strictEqual(embed.title, 'Your ticket has been closed');
        assert.ok(!/OSCAR-\d/.test(JSON.stringify(embed)), 'no old-style ID');
        assert.strictEqual(embed.fields.find(f => f.name === 'Ticket').value, `\`${ticket.ticketId}\``);
        assert.ok(!embed.description.includes(ticket.ticketId), 'the ID is not repeated in the text');
        assert.ok(embed.description.includes(`<@${s.staff.id}>`) && embed.description.includes('> test'));
        assert.ok(/ticket owner's DMs/.test(s.sent.at(-1).embeds[0].toJSON().description) && !/could not/.test(s.sent.at(-1).embeds[0].toJSON().description));
    });

    await test('the DM still reaches an owner who left the server, and the channel says so truthfully when it cannot', async () => {
        const left = closingSetup({ ownerInServer: false });
        const t1 = await openTicket(left);
        await ticketSystem.closeTicketFlow(left.channel, t1, left.staff);
        const transcripts = left.dms.filter(dm => dm.embeds[0].toJSON().title === 'Your ticket has been closed');
        assert.strictEqual(transcripts.length, 1, 'sent through the account, not the member');

        const closed = closingSetup({ dmWorks: false });
        const t2 = await openTicket(closed);
        await ticketSystem.closeTicketFlow(closed.channel, t2, closed.staff);
        assert.ok(/could not be sent/.test(closed.sent.at(-1).embeds[0].toJSON().description));
    });

    await test('a ticket closed with nobody on record has no broken mention', async () => {
        const s = closingSetup();
        const ticket = await openTicket(s);
        await ticketSystem.closeTicketFlow(s.channel, ticket, { id: 'bot', tag: 'Oscar#1' });
        const text = s.dms[0].embeds[0].toJSON().description;
        assert.ok(!text.includes('<@>'));
    });

    await test('the rating request names the ticket', () => {
        const request = ticketFeedback.buildRequest({ ticketId: 'cyberflang-3gs2S1' }, 'Test Server');
        assert.ok(request.embeds[0].toJSON().description.includes('cyberflang-3gs2S1'));
    });

    console.log(`\n${passed} passed`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
