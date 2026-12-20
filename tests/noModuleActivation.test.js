'use strict';

// Regression guard: Oscar features must not be gated behind a generic
// /module enable/disable command. Feature-specific setup remains available.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const commandDir = path.join(root, 'commands');
const commandFiles = fs.readdirSync(commandDir);

assert.ok(!commandFiles.includes('module.js'), 'generic /module activation command must not be registered');
assert.ok(!fs.existsSync(path.join(root, 'services', 'moduleRegistry.js')), 'unused module registry must not remain');
assert.ok(!fs.existsSync(path.join(root, 'services', 'config.js')), 'unused module toggle service must not remain');

for (const file of commandFiles.filter(name => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(commandDir, file), 'utf8');
    assert.doesNotMatch(source, /require\(['"]\.\.\/services\/(?:config|moduleRegistry)['"]\)/,
        `${file} must not depend on the removed module activation system`);
}

console.log('4/4 no-module-activation checks passed.');
