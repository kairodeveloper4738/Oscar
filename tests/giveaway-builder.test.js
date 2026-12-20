'use strict';

// Standalone functional test suite for services/giveawayMessage.js and
// the advanced-builder additions to services/giveaways.js.
// Run with: node tests/giveaway-builder.test.js
//
// NOTE ON THIS SANDBOX: this file could not actually be executed
// while writing it - this container's prebuilt better-sqlite3 native
// binary doesn't match its platform, and there is no network access
// here to rebuild it from source. It follows the exact isolated-DB
// pattern already used by the other tests, which the project's
// own better-sqlite3 install (already working, since the production database
// exists) will run normally.

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const TEST_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-giveaway-test-')), 'test.sqlite');
process.env.OSCAR_TEST_DB_PATH = TEST_DB_PATH;

const gm = require('../services/giveawayMessage');
const giveaways = require('../services/giveaways');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok - ${name}`);
    } catch (err) {
        failed++;
        failures.push({ name, err });
        console.log(`  FAIL - ${name}`);
        console.log(`         ${err.message}`);
    }
}

function fakeMember(id, { roleIds = [], joinedDaysAgo = 365, accountDaysOld = 365, boosting = false } = {}) {
    return {
        id,
        user: { id, bot: false, createdTimestamp: Date.now() - accountDaysOld * 86_400_000 },
        joinedTimestamp: Date.now() - joinedDaysAgo * 86_400_000,
        premiumSince: boosting ? Date.now() : null,
        roles: { cache: new Map(roleIds.map(r => [r, true])) }
    };
}

// Canonical message builder

test('validateConfig catches an oversized embed description', () => {
    const { valid, errors } = gm.validateConfig({
        prize: 'X', winnerCount: 1, mode: 'embed',
        embed: { description: 'a'.repeat(5000), fields: [] },
        button: {}
    });
    assert.strictEqual(valid, false);
    assert.ok(errors.some(e => e.includes('4,096') === false && e.includes('embed description')));
});

test('validateConfig passes a well-formed config', () => {
    const { valid } = gm.validateConfig({
        prize: 'Nitro', winnerCount: 1, mode: 'embed',
        embed: { description: 'short', fields: [] }, button: {}
    });
    assert.strictEqual(valid, true);
});

test('validateConfig requires content in raw mode', () => {
    const { valid, errors } = gm.validateConfig({ prize: 'X', winnerCount: 1, mode: 'raw', content: '', embed: {}, button: {} });
    assert.strictEqual(valid, false);
    assert.ok(errors.some(e => /content/i.test(e)));
});

test('isValidImageUrl accepts real extensions and Discord CDN links, rejects garbage', () => {
    assert.ok(gm.isValidImageUrl('https://example.com/banner.png'));
    assert.ok(gm.isValidImageUrl('https://cdn.discordapp.com/attachments/1/2/file'));
    assert.ok(!gm.isValidImageUrl('not a url'));
    assert.ok(!gm.isValidImageUrl('https://example.com/page.html'));
    assert.ok(!gm.isValidImageUrl('ftp://example.com/img.png'));
});

test('normalizeHexColor accepts # and bare hex, rejects invalid', () => {
    assert.strictEqual(gm.normalizeHexColor('#5865F2'), 0x5865F2);
    assert.strictEqual(gm.normalizeHexColor('5865F2'), 0x5865F2);
    assert.strictEqual(gm.normalizeHexColor('not-a-color'), null);
    assert.strictEqual(gm.normalizeHexColor('#ZZZZZZ'), null);
});

test('resolvePlaceholders substitutes known tokens and leaves unknown ones untouched', () => {
    const text = gm.resolvePlaceholders('{{prize}} hosted by {{host_mention}} - {{not_a_real_token}}', {
        prize: 'Nitro', hostId: '123'
    });
    assert.strictEqual(text, 'Nitro hosted by <@123> - {{not_a_real_token}}');
});

test('buildGiveawayMessage uses the same builder for every render - no separate preview path exists', () => {
    const config = {
        id: 1, prize: 'Cape', winnerCount: 1, status: 'active', mode: 'embed',
        embed: { description: null, fields: [] }, button: {}, requirements: {}, bonusRules: [], entryCount: 0
    };
    const a = gm.buildGiveawayMessage(config);
    const b = gm.buildGiveawayMessage(config, { preview: true });
    assert.strictEqual(a.embeds[0].data.title, b.embeds[0].data.title);
    assert.strictEqual(a.embeds[0].data.description, b.embeds[0].data.description);
    // Preview mode strengthens allowed-mentions safety but never
    // changes rendered content - that's the whole point.
    assert.deepStrictEqual(b.allowedMentions, { parse: [] });
});

test('buildGiveawayMessage renders a disabled/closed entry button when requested', () => {
    const config = { id: 2, prize: 'X', winnerCount: 1, status: 'ended', mode: 'embed', embed: { fields: [] }, button: {}, requirements: {}, bonusRules: [] };
    const payload = gm.buildGiveawayMessage(config, { disabled: true });
    const button = payload.components[0].components[0];
    assert.strictEqual(button.data.disabled, true);
});

test('buildRequirementLines / buildBonusLines describe ANY vs ALL and weighted bonuses', () => {
    const anyLines = gm.buildRequirementLines({ requirements: { requiredRoleIds: ['1', '2'], requiredMode: 'ANY', blockedRoleIds: [] } });
    assert.ok(anyLines[0].includes(' or '));

    const allLines = gm.buildRequirementLines({ requirements: { requiredRoleIds: ['1', '2'], requiredMode: 'ALL', blockedRoleIds: [] } });
    assert.ok(allLines[0].includes(' and '));

    const bonusLines = gm.buildBonusLines({ bonusRules: [{ type: 'booster', weight: 2 }, { type: 'role', roleId: '9', weight: 3 }] });
    assert.strictEqual(bonusLines.length, 2);
    assert.ok(bonusLines[1].includes('<@&9>'));
});

// Giveaway lifecycle (isolated sqlite)

test('createGiveaway persists advanced config and configFromRow round-trips it', () => {
    const giveaway = giveaways.createGiveaway({
        guildId: 'g1', channelId: 'c1', hostId: 'h1', prize: 'VIP Rank',
        description: 'desc', winnerCount: 2, endsAt: Date.now() + 3_600_000,
        requiredRoleIds: ['r1', 'r2'], requirementMode: 'ANY', blockedRoleIds: ['r3'],
        bonusRules: [{ type: 'booster', weight: 2 }],
        mode: 'both', content: 'Raw content here',
        embed: { author: { name: 'Oscar' }, footer: { text: 'footer' }, fields: [{ name: 'F', value: 'V', inline: true }] },
        button: { label: 'Join Up', emoji: '🎉', style: 'Success' },
        allowedMentions: { everyone: false, roles: true, users: true },
        result: { content: 'GG {{winners}}' },
        dm: { enabled: true, message: 'You won!' }
    });

    assert.strictEqual(giveaway.status, giveaways.STATUS.ACTIVE);

    const config = giveaways.configFromRow(giveaway, { guildName: 'Test Guild' });
    assert.strictEqual(config.requirements.requiredMode, 'ANY');
    assert.deepStrictEqual(config.requirements.requiredRoleIds, ['r1', 'r2']);
    assert.strictEqual(config.button.label, 'Join Up');
    assert.strictEqual(config.embed.author.name, 'Oscar');
    assert.strictEqual(config.embed.fields.length, 1);
    assert.strictEqual(config.dm.enabled, true);
    assert.strictEqual(config.mode, 'both');

    const payload = giveaways.buildGiveawayPayload(giveaway, { guildName: 'Test Guild' });
    assert.strictEqual(payload.content, 'Raw content here');
    assert.ok(payload.embeds[0].data.fields.some(f => f.name === 'F'));
});

test('a scheduled giveaway is created with status=scheduled and no message yet', () => {
    const now = Date.now();
    const giveaway = giveaways.createGiveaway({
        guildId: 'g1', channelId: 'c1', hostId: 'h1', prize: 'Scheduled Prize',
        winnerCount: 1, endsAt: now + 3_600_000 + 86_400_000, scheduledPostAt: now + 3_600_000
    });

    assert.strictEqual(giveaway.status, giveaways.STATUS.SCHEDULED);
    assert.strictEqual(giveaway.message_id, null);
    assert.strictEqual(giveaway.duration_ms, 86_400_000);
});

test('checkEligibility respects ANY vs ALL required-role modes', () => {
    const giveawayAny = giveaways.createGiveaway({
        guildId: 'g2', channelId: 'c1', hostId: 'h1', prize: 'X', winnerCount: 1,
        endsAt: Date.now() + 3_600_000, requiredRoleIds: ['a', 'b'], requirementMode: 'ANY'
    });

    const memberWithOne = fakeMember('u1', { roleIds: ['a'] });
    const memberWithNeither = fakeMember('u2', { roleIds: ['z'] });

    assert.strictEqual(giveaways.checkEligibility(giveawayAny, memberWithOne).eligible, true);
    assert.strictEqual(giveaways.checkEligibility(giveawayAny, memberWithNeither).eligible, false);

    const giveawayAll = giveaways.createGiveaway({
        guildId: 'g2', channelId: 'c1', hostId: 'h1', prize: 'Y', winnerCount: 1,
        endsAt: Date.now() + 3_600_000, requiredRoleIds: ['a', 'b'], requirementMode: 'ALL'
    });

    assert.strictEqual(giveaways.checkEligibility(giveawayAll, memberWithOne).eligible, false);
    const memberWithBoth = fakeMember('u3', { roleIds: ['a', 'b'] });
    assert.strictEqual(giveaways.checkEligibility(giveawayAll, memberWithBoth).eligible, true);
});

test('enterGiveaway + pickWinners full lifecycle still works with the new columns present', () => {
    const giveaway = giveaways.createGiveaway({
        guildId: 'g3', channelId: 'c1', hostId: 'h1', prize: 'Lifecycle Test', winnerCount: 1,
        endsAt: Date.now() + 3_600_000
    });

    const members = new Map();
    for (let i = 0; i < 5; i++) {
        const member = fakeMember(`m${i}`);
        members.set(member.id, member);
        const result = giveaways.enterGiveaway(giveaway, member);
        assert.strictEqual(result.ok, true);
    }

    const stats = giveaways.getEntryStats(giveaway.id);
    assert.strictEqual(stats.entries, 5);

    const fakeGuild = { members: { cache: members } };
    const winners = giveaways.pickWinners(fakeGuild, giveaway, 1, { excludeUserIds: [] });
    assert.strictEqual(winners.length, 1);
    assert.ok(members.has(winners[0]));
});

console.log(`\n${passed}/${passed + failed} assertions passed.`);
if (failed) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f.name}: ${f.err.message}`);
}
process.exitCode = failed ? 1 : 0;
