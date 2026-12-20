'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'tempChannelsUI.js'), 'utf8');
const start = source.indexOf("        case 'panelch': {");
const end = source.indexOf("        default:", start);
assert.ok(start >= 0 && end > start, 'panel channel selection handler exists');
const handler = source.slice(start, end);

assert.ok(handler.includes('await interaction.deferUpdate()'), 'acknowledges the select interaction before posting');
assert.ok(handler.includes('await interaction.guild.channels.fetch'), 'fetches the selected channel instead of trusting stale cache');
assert.ok(handler.includes('PermissionFlagsBits.ViewChannel'), 'checks View Channel permission');
assert.ok(handler.includes('PermissionFlagsBits.SendMessages'), 'checks Send Messages permission');
assert.ok(handler.includes('PermissionFlagsBits.EmbedLinks'), 'checks Embed Links permission');
assert.ok(handler.includes('await channel.send(buildPanel(interaction.guild))'), 'posts the actual member panel');
assert.ok(handler.includes('interaction.editReply'), 'updates the acknowledged setup interaction');
assert.ok(handler.includes("log.error('Could not complete temporary channel panel posting'"), 'logs the underlying posting failure');

console.log('  ok - temporary channel panel selection is acknowledged before network work');
console.log('  ok - selected channel and bot permissions are validated');
console.log('  ok - success and failure are reported without an expired interaction');
