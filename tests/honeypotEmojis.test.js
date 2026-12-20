'use strict';

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { Collection } = require('discord.js');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-app-emojis-'));
process.env.DATA_DIR = dataDir;

const emojis = require('../safety/src/utils/emojis');
const ui = require('../safety/src/modules/honeypot/ui');
const verificationUI = require('../safety/src/modules/verification/ui');
const store = require('../safety/src/utils/store');
const honeypot = require('../safety/src/modules/honeypot');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const custom = (id, name, animated = false) => ({
  id, name, animated,
  toString: () => `<${animated ? 'a' : ''}:${name}:${id}>`,
});

async function syncApplicationEmojis({ failNames = [] } = {}) {
  const cache = new Collection();
  let nextId = 7000;
  const manager = {
    cache,
    failNames: new Set(failNames),
    fetch: async () => new Collection(cache),
    create: async ({ name }) => {
      if (manager.failNames.has(name)) throw new Error(`mock upload failure: ${name}`);
      const emoji = custom(String(++nextId), name);
      cache.set(emoji.id, emoji);
      return emoji;
    },
    delete: async (emoji) => { cache.delete(emoji.id); },
  };
  const client = { application: { emojis: manager } };
  const result = await emojis.sync(client);
  return { result, manager, cache, client };
}

 test('all local Oscar emoji assets are registered as application emojis', async () => {
  const { result, cache } = await syncApplicationEmojis();
  assert.strictEqual(result.ready, emojis.EMOJI_NAMES.length);
  assert.strictEqual(result.missing.length, 0);
  assert.strictEqual(cache.size, emojis.EMOJI_NAMES.length);
  for (const name of emojis.EMOJI_NAMES) {
    assert.ok(emojis.e(name), `${name} resolves to application emoji markup`);
    assert.match(emojis.e(name), new RegExp(`^<:${name}:\\d+>$`));
  }
});

test('unchanged application emojis are reused without duplicate uploads', async () => {
  const result = await emojis.sync(appFixture.client);
  assert.strictEqual(result.uploaded, 0);
  assert.strictEqual(result.reused, emojis.EMOJI_NAMES.length);
  assert.strictEqual(result.ready, emojis.EMOJI_NAMES.length);
});

test('application emoji resolution ignores matching emojis in a server cache', () => {
  const serverEmoji = custom('123456789012345678', 'oscar_warning');
  const guild = { emojis: { cache: new Collection([[serverEmoji.id, serverEmoji]]) } };
  assert.notStrictEqual(emojis.resolve('warning')?.id, serverEmoji.id);
  assert.strictEqual(emojis.resolveMarkup('warning', guild), emojis.e('warning'));
});

test('missing application emoji has no Unicode or server-emoji substitution', async () => {
  // A missing asset remains unresolved even if a guild happens to have a
  // similarly named emoji. This is a separate name not present in the asset set.
  const guildEmoji = custom('123456789012345678', 'oscar_not_in_assets');
  const guild = { emojis: { cache: new Collection([[guildEmoji.id, guildEmoji]]) } };
  assert.strictEqual(emojis.e('not_in_assets'), '');
  assert.strictEqual(emojis.resolve('not_in_assets', guild), null);
  assert.match(emojis.setupInstructions(['oscar_warning']), /application.*emoji access/);
});

test('honeypot panel uses application-owned warning, shield and info emojis', () => {
  const payload = ui.buildPanel({ honeypotPurgeMinutes: 10, honeypotTimeoutHours: 24 }, 'Test Guild');
  const json = JSON.stringify(payload.components[0].toJSON());
  assert.strictEqual(payload.components[0].toJSON().accent_color, ui.RED);
  assert.match(json, /HONEYPOT SAFETY CHANNEL/);
  assert.ok(json.includes('protected **Test Guild honeypot channel**'));
  assert.match(json, /Plain text messages are deleted automatically/);
  assert.doesNotMatch(json, /Plain text is permitted/);
  assert.match(json, /10 minutes/);
  assert.match(json, /24-hour timeout/);
  assert.match(json, /not a ban/);
  assert.ok(json.includes(emojis.e('warning')));
  assert.ok(json.includes(emojis.e('shield')));
  assert.doesNotMatch(json, /⚠️|🛡️|ℹ️/);
});

test('information button uses the real application emoji ID', () => {
  const payload = ui.buildPanel({ honeypotPurgeMinutes: 10, honeypotTimeoutHours: 24 }, 'Test Guild');
  const row = payload.components[0].toJSON().components.find((component) => component.type === 1);
  assert.ok(row, 'action row exists');
  const button = row.components[0];
  assert.strictEqual(button.custom_id, ui.WHY_ID);
  assert.strictEqual(button.label, 'Why am I seeing this?');
  assert.deepStrictEqual(button.emoji, {
    id: emojis.resolve('info').id,
    name: 'oscar_info',
    animated: false,
  });
  assert.strictEqual(button.style, 2);
});

test('info button interaction replies ephemerally with application emoji markup', async () => {
  let reply;
  await ui.handleButton({
    customId: ui.WHY_ID,
    guild: { name: 'Test Guild', id: 'guild-test' },
    reply: async (payload) => { reply = payload; },
  });
  assert.ok(reply);
  assert.ok(reply.flags & 64, 'ephemeral flag is set');
  const json = JSON.stringify(reply.components[0].toJSON());
  assert.match(json, /Why this channel is protected/);
  assert.match(json, /action the server chose/);
  assert.ok(json.includes(emojis.e('info')));
});

test('verification panel replaces legacy server-owned custom emoji with Oscar application emoji', () => {
  const guild = { id: 'guild-verification', name: 'Verification Test' };
  const config = {
    mode: 'button',
    panel: {
      title: 'Verify to enter',
      description: null,
      buttonLabel: 'Verify',
      buttonEmoji: '<:server_owned_check:123456789012345678>',
      color: '#57f287',
    },
  };
  const payload = verificationUI.buildPanel(guild, config);
  const components = payload.components[0].toJSON().components;
  const row = components.find((component) => component.type === 1);
  assert.strictEqual(row.components[0].emoji.id, emojis.resolve('verified').id);
  assert.notStrictEqual(row.components[0].emoji.id, '123456789012345678');
  assert.strictEqual(row.components[1].emoji.id, emojis.resolve('info').id);
});

test('verification panel keeps an explicitly selected Unicode emoji', () => {
  const guild = { id: 'guild-verification-unicode', name: 'Verification Test' };
  const config = {
    mode: 'button',
    panel: { title: 'Verify', buttonLabel: 'Verify', buttonEmoji: '🔑', color: '#57f287' },
  };
  const payload = verificationUI.buildPanel(guild, config);
  const row = payload.components[0].toJSON().components.find((component) => component.type === 1);
  assert.deepStrictEqual(row.components[0].emoji, { name: '🔑' });
});

test('honeypot detection flags restricted content but not plain text', () => {
  const cases = [
    [{ attachments: new Collection([['a', {}]]) }, 'File / image / media attachment'],
    [{ stickers: new Collection([['s', {}]]) }, 'Sticker'],
    [{ embeds: [{}] }, 'Embed-generating content'],
    [{ poll: {} }, 'Poll'],
    [{ content: 'visit https://example.com' }, 'Link / invite / domain'],
  ];
  for (const [message, reason] of cases) assert.ok(honeypot.detect(message).includes(reason), reason);
  assert.deepStrictEqual(honeypot.detect({ content: 'hello there', attachments: new Collection(), stickers: new Collection(), embeds: [] }), []);
});

function plainTextMessage(guildId, channelId, policy) {
  const s = store.guild(guildId);
  s.honeypotChannelIds = [channelId];
  s.honeypotPlainText = policy;
  const seen = { deleted: false, timeout: false, fetched: false };
  const member = { timeout: async () => { seen.timeout = true; } };
  const message = {
    id: `msg-${guildId}`, guildId, channelId, partial: false,
    author: { id: 'u', bot: false, tag: 'member#0001', createdTimestamp: Date.now(), displayAvatarURL: () => 'https://example.test/a.png', send: async () => {} },
    channel: { name: 'honeypot', permissionsFor: () => ({ has: () => true }) },
    member,
    guild: { id: guildId, name: 'G', members: { me: {}, fetch: async () => { seen.fetched = true; return member; } }, channels: { fetch: async () => new Collection(), cache: new Collection() } },
    content: 'ordinary text', attachments: new Collection(), stickers: new Collection(), embeds: [],
    delete: async () => { seen.deleted = true; },
  };
  return { message, seen };
}

test('plain text is deleted without any punishment by default', async () => {
  const { message, seen } = plainTextMessage('guild-plain', 'channel-plain', undefined);
  store.guild('guild-plain').honeypotPlainText = 'delete';
  assert.strictEqual(await honeypot.handleMessage(message), true);
  assert.strictEqual(seen.deleted, true, 'message removed');
  assert.strictEqual(seen.timeout, false, 'nobody is timed out');
});

test('plain text can be left alone or punished like other content', async () => {
  const keep = plainTextMessage('guild-keep', 'channel-keep', 'ignore');
  await honeypot.handleMessage(keep.message);
  assert.strictEqual(keep.seen.deleted, false, 'left alone');

  const punish = plainTextMessage('guild-pun', 'channel-pun', 'punish');
  await honeypot.handleMessage(punish.message);
  assert.strictEqual(punish.seen.deleted, true);
  assert.strictEqual(punish.seen.timeout, true, 'treated as a trigger');
});

test('GIF-hosting links remain restricted by honeypot detection', () => {
  assert.ok(honeypot.detect({ content: 'https://tenor.com/view/example' }).includes('Link / invite / domain'));
  assert.ok(honeypot.detect({ content: 'https://giphy.com/gifs/example' }).includes('Link / invite / domain'));
});

test('recent-message cleanup deletes only the target user messages in the configured window', async () => {
  const now = Date.now();
  let deletedIds = [];
  const target = { author: { id: 'target-user' }, createdTimestamp: now - 30_000 };
  const other = { author: { id: 'other-user' }, createdTimestamp: now - 20_000 };
  const old = { author: { id: 'target-user' }, createdTimestamp: now - 20 * 60_000 };
  const batch = new Collection([['1', target], ['2', other], ['3', old]]);
  const channel = {
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => batch },
    bulkDelete: async (messages) => { deletedIds = [...messages.keys()]; return messages; },
  };
  const guild = {
    members: { me: {} },
    channels: { fetch: async () => new Collection([['channel', channel]]), cache: new Collection() },
  };
  const count = await honeypot.purgeRecent(guild, 'target-user', 10);
  assert.strictEqual(count, 1);
  assert.deepStrictEqual(deletedIds, ['1']);
});

test('enforcement deletes restricted message, times out, sends DM and logs event', async () => {
  const s = store.guild('guild-enforce');
  s.honeypotTimeoutHours = 24;
  s.honeypotPurgeMinutes = 10;
  s.honeypotLogChannelId = 'honeypot-log';
  let deleted = false;
  let timeoutMs = 0;
  let dm = false;
  let logged = false;
  const member = { timeout: async (ms) => { timeoutMs = ms; } };
  const guild = {
    id: 'guild-enforce', name: 'Test Guild', members: { me: {}, fetch: async () => member },
    channels: {
      fetch: async () => new Collection(),
      cache: new Collection([['honeypot-log', { isTextBased: () => true, send: async ({ embeds }) => { logged = true; assert.match(embeds[0].toJSON().title, /Honeypot triggered/); } }]]),
    },
  };
  const author = {
    id: 'user-enforce', tag: 'user#0001', createdTimestamp: Date.now(),
    displayAvatarURL: () => 'https://example.test/avatar.png',
    send: async () => { dm = true; },
  };
  const message = {
    id: 'restricted-message', guild, guildId: guild.id, channelId: 'channel-enforce', channel: { id: 'channel-enforce' },
    author, member, content: 'https://bad.example', attachments: new Collection(), stickers: new Collection(),
    delete: async () => { deleted = true; },
  };
  await honeypot.punish(message, ['Link / invite / domain']);
  assert.strictEqual(deleted, true, 'triggering message deleted');
  assert.strictEqual(timeoutMs, 24 * 60 * 60 * 1000, 'configured timeout applied');
  assert.strictEqual(dm, true, 'DM warning attempted');
  assert.strictEqual(logged, true, 'honeypot event logged');
});

function enforcementFixture(guildId, settings) {
  const s = store.guild(guildId);
  Object.assign(s, { honeypotLogChannelId: 'log', honeypotPurgeMinutes: 0, honeypotDm: true }, settings);
  const calls = { dm: [], kicked: false, bans: [], unbans: [] };
  const member = { timeout: async () => {}, kick: async () => { calls.kicked = true; } };
  const guild = {
    id: guildId, name: 'Test Guild', members: {
      me: {}, fetch: async () => member,
      ban: async (id, opts) => { calls.bans.push([id, opts]); },
      unban: async (id) => { calls.unbans.push(id); },
    },
    channels: { fetch: async () => new Collection(), cache: new Collection([['log', { isTextBased: () => true, send: async () => {} }]]) },
  };
  const author = { id: `u-${guildId}`, tag: 'u#1', createdTimestamp: Date.now(), displayAvatarURL: () => 'https://example.test/a.png', send: async (p) => { calls.dm.push(p.embeds[0].toJSON().description); } };
  const message = {
    id: `m-${guildId}`, guild, guildId, channelId: 'c', channel: { id: 'c' }, author, member,
    content: 'https://bad.example', attachments: new Collection(), stickers: new Collection(), delete: async () => {},
  };
  return { s, calls, message, author };
}

test('kick, softban and ban each do what the server chose, and the DM goes out first', async () => {
  const kick = enforcementFixture('hp-kick', { honeypotAction: 'kick' });
  await honeypot.punish(kick.message, ['Link / invite / domain']);
  assert.strictEqual(kick.calls.kicked, true);
  assert.match(kick.calls.dm[0], /kicked/);

  const soft = enforcementFixture('hp-soft', { honeypotAction: 'softban', honeypotBanDeleteDays: 3 });
  await honeypot.punish(soft.message, ['Link / invite / domain']);
  assert.strictEqual(soft.calls.bans.length, 1);
  assert.strictEqual(soft.calls.bans[0][1].deleteMessageSeconds, 3 * 86400);
  assert.deepStrictEqual(soft.calls.unbans, [soft.author.id], 'softban lifts the ban straight away');

  const ban = enforcementFixture('hp-ban', { honeypotAction: 'ban', honeypotBanDays: 0, honeypotBanDeleteDays: 0 });
  await honeypot.punish(ban.message, ['Link / invite / domain']);
  assert.strictEqual(ban.calls.bans[0][1].deleteMessageSeconds, 0);
  assert.strictEqual(ban.calls.unbans.length, 0, 'permanent ban stays');
  assert.match(ban.calls.dm[0], /banned/);
});

test('delete-only action removes the message and punishes nobody', async () => {
  const only = enforcementFixture('hp-del', { honeypotAction: 'delete' });
  await honeypot.punish(only.message, ['Link / invite / domain']);
  assert.strictEqual(only.calls.kicked, false);
  assert.strictEqual(only.calls.bans.length, 0);
  assert.match(only.calls.dm[0], /No other action was taken/);
});

test('the DM can carry a staff note and, for a kick, the saved invite link', async () => {
  const fx = enforcementFixture('hp-inv', { honeypotAction: 'kick', honeypotDmNote: 'Appeal in #support', honeypotInvite: { code: 'abc123', url: 'https://discord.gg/abc123', createdByOscar: false, expiresAt: null, maxUses: 0 } });
  fx.message.guild.invites = { fetch: async () => ({ code: 'abc123', expiresTimestamp: null, maxUses: 0, uses: 1, guild: { id: 'hp-inv' } }) };
  await honeypot.punish(fx.message, ['Link / invite / domain']);
  assert.match(fx.calls.dm[0], /Appeal in #support/);
  assert.match(fx.calls.dm[0], /https:\/\/discord\.gg\/abc123/);

  const timeout = enforcementFixture('hp-inv2', { honeypotAction: 'timeout', honeypotInvite: { code: 'abc123', url: 'https://discord.gg/abc123', createdByOscar: false } });
  await honeypot.punish(timeout.message, ['Link / invite / domain']);
  assert.doesNotMatch(timeout.calls.dm[0], /discord\.gg/, 'a timed-out member is still in the server, so no link');
});

test('invite links: parsing, permanent versus temporary, wrong server and expired', async () => {
  const invites = require('../safety/src/modules/honeypot/invite');
  assert.strictEqual(invites.parseCode('https://discord.gg/abc123'), 'abc123');
  assert.strictEqual(invites.parseCode('discord.com/invite/Xy-9'), 'Xy-9');
  assert.strictEqual(invites.parseCode('abc123'), 'abc123');
  assert.strictEqual(invites.parseCode('not a link!'), null);

  const mk = (guildId, inv) => ({ id: guildId, invites: { fetch: async () => { if (!inv) throw new Error('Unknown Invite'); return inv; } }, client: { fetchInvite: async () => { throw new Error('nope'); } } });
  const staff = { id: 'staff1' };
  const later = Date.now() + 3600_000;

  const perm = await invites.apply(mk('hi1', { code: 'perm', expiresTimestamp: null, maxUses: 0, uses: 0, guild: { id: 'hi1' } }), staff, { link: 'https://discord.gg/perm' });
  assert.ok(perm.ok && /Permanent link/.test(perm.text), perm.text);

  const temp = await invites.apply(mk('hi2', { code: 'tmp', expiresTimestamp: later, maxUses: 5, uses: 0, guild: { id: 'hi2' } }), staff, { link: 'discord.gg/tmp' });
  assert.ok(temp.ok && /Temporary link/.test(temp.text) && /cannot renew/.test(temp.text), temp.text);

  assert.ok(/different server/.test((await invites.apply(mk('hi3', { code: 'x', expiresTimestamp: null, guild: { id: 'other' } }), staff, { link: 'discord.gg/xyz' })).text));
  assert.ok(/does not exist/.test((await invites.apply(mk('hi4', null), staff, { link: 'discord.gg/gone' })).text));
  assert.ok(/expired/.test((await invites.apply(mk('hi5', { code: 'old', expiresTimestamp: Date.now() - 1000, guild: { id: 'hi5' } }), staff, { link: 'discord.gg/old' })).text));

  const cleared = await invites.apply(mk('hi1', null), staff, { clear: true });
  assert.strictEqual(store.guild('hi1').honeypotInvite, null);
  assert.ok(cleared.ok);
});

test('Oscar creates an invite with the chosen expiry and renews it when it stops working', async () => {
  const invites = require('../safety/src/modules/honeypot/invite');
  const { PermissionFlagsBits, ChannelType } = require('discord.js');
  const made = [];
  const channel = {
    id: 'ch1', type: ChannelType.GuildText,
    permissionsFor: () => ({ has: (f) => f === PermissionFlagsBits.CreateInstantInvite || f === PermissionFlagsBits.ViewChannel }),
    createInvite: async (o) => { made.push(o); return { code: `new${made.length}`, expiresTimestamp: o.maxAge ? Date.now() + o.maxAge * 1000 : null }; },
  };
  let alive = true;
  const guild = {
    id: 'hc1', members: { me: {} }, roles: { everyone: {} }, rulesChannel: channel, systemChannel: null,
    channels: { cache: new Collection([['ch1', channel]]) },
    invites: { fetch: async ({ code }) => { if (!alive && code === 'new1') throw new Error('gone'); return { code, expiresTimestamp: null, maxUses: 0, uses: 0, guild: { id: 'hc1' } }; } },
    client: { fetchInvite: async () => { throw new Error('nope'); } },
  };

  const result = await invites.apply(guild, { id: 'staff' }, { hours: 24, maxUses: 1 });
  assert.ok(result.ok && /Temporary link/.test(result.text) && /new link automatically/.test(result.text), result.text);
  assert.strictEqual(made[0].maxAge, 86400);
  assert.strictEqual(made[0].maxUses, 1);

  assert.strictEqual((await invites.forDm(guild)).url, 'https://discord.gg/new1');
  alive = false;
  const renewed = await invites.forDm(guild);
  assert.strictEqual(renewed.renewed, true);
  assert.strictEqual(renewed.url, 'https://discord.gg/new2');

  const permanent = await invites.apply(guild, { id: 'staff' }, { hours: 0, maxUses: 0 });
  assert.ok(/Permanent link/.test(permanent.text));
  assert.strictEqual(made[2].maxAge, 0);
});

test('settings panel: values are validated and the panel follows the chosen action', async () => {
  const settings = require('../safety/src/modules/honeypot/settings');
  assert.deepStrictEqual(settings.parseNums({ hours: '48', purge: '0', delDays: '7', banDays: '30' }).values,
    { honeypotTimeoutHours: 48, honeypotPurgeMinutes: 0, honeypotBanDeleteDays: 7, honeypotBanDays: 30 });
  for (const bad of [{ hours: '0' }, { hours: '673' }, { purge: '61' }, { delDays: '8' }, { banDays: '366' }, { hours: 'x' }]) {
    assert.ok(settings.parseNums({ hours: '24', purge: '10', delDays: '1', banDays: '0', ...bad }).error, JSON.stringify(bad));
  }

  const json = (s) => JSON.stringify(ui.buildPanel(s, 'Creativity').components[0].toJSON());
  assert.match(json({ honeypotAction: 'kick', honeypotPurgeMinutes: 10 }), /kicks/);
  assert.match(json({ honeypotAction: 'ban', honeypotBanDays: 7, honeypotPurgeMinutes: 10 }), /bans\*\* the account for \*\*7 days/);
  assert.match(json({ honeypotAction: 'ban', honeypotBanDays: 0, honeypotPurgeMinutes: 10 }), /bans\*\* the account/);
  assert.match(json({ honeypotAction: 'timeout', honeypotPurgeMinutes: 0 }), /^((?!previous 0 minutes).)*$/);
  assert.match(json({ honeypotPlainText: 'ignore' }), /Plain text is allowed here/);
  assert.match(json({ honeypotPlainText: 'punish' }), /including plain text/);
});

test('settings controls are staff only and save what was chosen', async () => {
  const settings = require('../safety/src/modules/honeypot/settings');
  const { PermissionFlagsBits } = require('discord.js');
  const replies = [];
  const make = (customId, perms, extra = {}) => ({
    customId, guild: { id: 'hs1', name: 'G', channels: { cache: new Collection(), fetch: async () => null } }, user: { id: 'staff' },
    memberPermissions: { has: (f) => perms.includes(f) },
    isMessageComponent: () => true, isFromMessage: () => true,
    reply: async (p) => replies.push(p.content ?? p), update: async (p) => replies.push(p.content ?? 'updated'), ...extra,
  });

  await settings.handle(make('oscar_hp:act', [], { values: ['ban'] }));
  assert.match(replies.pop(), /Manage Server/);
  assert.notStrictEqual(store.guild('hs1').honeypotAction, 'ban');

  await settings.handle(make('oscar_hp:act', [PermissionFlagsBits.ManageGuild], { values: ['softban'] }));
  assert.strictEqual(store.guild('hs1').honeypotAction, 'softban');

  await settings.handle(make('oscar_hp:dm', [PermissionFlagsBits.ManageGuild]));
  assert.strictEqual(store.guild('hs1').honeypotDm, false);

  await settings.handle(make('oscar_hp:txt', [PermissionFlagsBits.ManageGuild], { values: ['punish'] }));
  assert.strictEqual(store.guild('hs1').honeypotPlainText, 'punish');
});

let appFixture;

(async () => {
  let failed = 0;
  try {
    appFixture = await syncApplicationEmojis();
  } catch (error) {
    console.error('Could not initialize application emoji test fixtures:', error.stack || error.message);
    process.exitCode = 1;
    fs.rmSync(dataDir, { recursive: true, force: true });
    return;
  }
  for (const { name, fn } of tests) {
    try { await fn(); console.log(`  ok  ${name}`); }
    catch (error) { failed++; console.error(`  FAIL  ${name}\n        ${error.stack || error.message}`); }
  }
  try {
    const warning = [...appFixture.cache.values()].find((emoji) => emoji.name === 'oscar_warning');
    appFixture.cache.delete(warning.id); // simulate deletion in the Discord application
    appFixture.manager.failNames.add('oscar_warning');
    const result = await emojis.sync(appFixture.client);
    assert.ok(result.missing.includes('oscar_warning'));
    assert.strictEqual(emojis.e('warning'), '', 'deleted/unavailable app emoji is not replaced by Unicode or a server emoji');
    console.log('  ok  deleted or unavailable application emoji resolves safely without a fallback');
  } catch (error) {
    failed++;
    console.error(`  FAIL  deleted or unavailable application emoji handling\n        ${error.stack || error.message}`);
  }
  console.log(`\n${tests.length + 1 - failed}/${tests.length + 1} passed`);
  store.flush();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})();
