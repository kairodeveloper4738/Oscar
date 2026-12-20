'use strict';

// Guards the "no footers anywhere" rule: Oscar's messages must never carry
// an embed footer or the "Today at ..." timestamp Discord shows for one.
// Run with: node tests/no-footers.test.js

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const skip = new Set(['node_modules', '.git', 'tests', 'data', 'logs']);
const banned = [/\.setFooter\s*\(/, /\.setTimestamp\s*\(/, /embeds\.footer\s*\(/];

function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

const problems = [];

for (const file of walk(root)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
        if (banned.some(pattern => pattern.test(line))) {
            problems.push(`${path.relative(root, file)}:${index + 1}  ${line.trim()}`);
        }
    });
}

if (problems.length) {
    console.error('Footers or timestamps found:\n' + problems.join('\n'));
    process.exitCode = 1;
} else {
    console.log('ok  no footers or timestamps in any source file');
}
