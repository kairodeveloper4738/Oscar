'use strict';

// Discord allows 100 global slash commands, 25 subcommands or groups per command,
// and about 8000 characters in a command definition. This keeps Oscar inside all three.

const assert = require('assert');
const path = require('path');
const commandLoader = require('../utils/commandLoader');

let passed = 0;
function test(name, fn) {
    try { fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { console.error(`  FAIL  ${name}\n        ${error.stack}`); process.exitCode = 1; }
}

const main = commandLoader.loadCommands(path.join(__dirname, '..', 'commands')).commands;
const safety = commandLoader.loadCommands(path.join(__dirname, '..', 'safety', 'src', 'commands')).commands;
const commands = new Map([...safety, ...main]);
const registered = commandLoader.toCommandData(commands);

test('the global command count stays well under Discord\'s limit of 100', () => {
    // The target is 90 or fewer. Until the panel commands replace the long lists, the hard limit is 95.
    assert.ok(registered.length <= 95, `${registered.length} commands are registered, keep it at 95 or fewer`);
});

test('internal handler commands are never registered', () => {
    const internal = [...commands.values()].filter(c => c.internal === true).map(c => c.data.name);
    assert.ok(internal.length >= 10, 'the ticket handler commands are marked internal');
    for (const name of internal) assert.ok(!registered.some(c => c.name === name), `${name} must not be registered`);
});

test('every command that says [Internal] is marked internal', () => {
    for (const command of commands.values()) {
        if (/\[Internal\]/.test(command.data.description ?? '')) assert.strictEqual(command.internal, true, `${command.data.name} says [Internal]`);
    }
});

test('no command goes over the subcommand, option or size limits', () => {
    for (const json of registered) {
        const subs = (json.options ?? []).filter(o => o.type === 1 || o.type === 2);
        assert.ok(subs.length <= 25, `/${json.name} has ${subs.length} subcommands`);
        assert.ok((json.options ?? []).length <= 25, `/${json.name} has too many options`);
        assert.ok(commandLoader.definitionSize(json) < 8000, `/${json.name} definition is ${commandLoader.definitionSize(json)} characters, Discord allows 8000`);
        assert.ok(json.description.length <= 100, `/${json.name} description is too long`);
    }
});

console.log(`\n${passed} passed`);
