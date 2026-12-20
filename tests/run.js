'use strict';

// Test runner for `npm test`.
//
// Each *.test.js file under tests/ is a standalone, self-contained
// Node script (see the header comment in each) that sets
// process.exitCode itself and cleans up after itself (isolated temp
// sqlite files, etc). They're executed here as separate child
// processes rather than require()'d in-process, because:
//
//   - Each test points
//     OSCAR_TEST_DB_PATH at its own throwaway sqlite file;
//     running them in the same process as this runner (or as each
//     other) risks require-cache and env-var bleed between them.
//
// *.manual-check.js files are intentionally excluded - their own
// header comments say they are standalone debugging aids that mock
// native modules in ways not meant to run as part of the real suite.
//
// This never touches Discord and never requires a bot token.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testsDir = __dirname;

const files = fs
    .readdirSync(testsDir)
    .filter(file => file.endsWith('.test.js'))
    .sort();

if (!files.length) {
    console.error('No *.test.js files found under tests/.');
    process.exit(1);
}

let failed = 0;

for (const file of files) {
    const fullPath = path.join(testsDir, file);

    console.log(`\n▶ ${file}`);

    const result = spawnSync(process.execPath, [fullPath], {
        stdio: 'inherit'
    });

    if (result.error) {
        console.error(`❌ ${file} failed to start: ${result.error.message}`);
        failed++;
        continue;
    }

    if (result.status !== 0) {
        console.error(`❌ ${file} exited with code ${result.status}`);
        failed++;
    }
}

console.log(`\n${files.length - failed}/${files.length} test file(s) passed.`);
process.exitCode = failed ? 1 : 0;
