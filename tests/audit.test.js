'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runAudit, render, oneLine } = require('../scripts/audit');

let passed = 0;
function test(name, fn) {
    try { fn(); passed += 1; console.log(`  ok - ${name}`); }
    catch (error) { console.error(`  FAIL  ${name}\n        ${error.stack}`); process.exitCode = 1; }
}

// A tiny project with one of everything the audit looks for.
function makeProject() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-audit-'));
    const write = (rel, content = '') => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
    };

    write('package.json', JSON.stringify({ dependencies: { used: '1', ghost: '1' } }));
    write('index.js', "const a = require('./services/a');\nrequire('./services/uses-db');\nconst used = require('used');\nconst { e } = { e: () => '' };\ne('star'); e('nope');\n");
    write('services/a.js', 'module.exports = {};\n');
    write('services/orphan.js', 'module.exports = {};\n');
    write('services/database.js', [
        "db.exec(`CREATE TABLE IF NOT EXISTS live_table (id INTEGER); CREATE TABLE IF NOT EXISTS dead_table (id INTEGER); CREATE TABLE IF NOT EXISTS tracker_table (id INTEGER);`);",
        "function readLive() { return db.prepare('SELECT * FROM live_table').all(); }",
        "function writeLive() { db.prepare('INSERT INTO live_table(id) VALUES (1)').run(); }",
        "function track() { db.prepare('INSERT INTO tracker_table(id) VALUES (1)').run(); }",
        "module.exports = { readLive, writeLive, track };"
    ].join('\n'));
    write('services/uses-db.js', "const db = require('./database'); db.readLive(); db.writeLive(); db.track();\n");
    write('commands/ping.js', "module.exports = { data: new SlashCommandBuilder().setName('ping').addSubcommand(s => s.setName('sub')), execute() {} };\n");
    write('commands/ticket-x.js', "module.exports = { internal: true, data: new SlashCommandBuilder()\n  .setName('ticket-x'), execute() {} };\n");
    write('assets/emojis/oscar_star.png');
    write('assets/emojis/oscar_idle.png');
    write('tests/a.test.js', "require('../services/missing');\n");
    write('README.md', 'Use `/ping` and `/gone`.\n');
    write('CHANGES.md', 'Removed the cyflixel code.\n');
    write('notes.txt', 'cyflixel notes\n');
    return root;
}

const root = makeProject();
const result = runAudit(root);
const group = id => result.groups.find(g => g.id === id).findings;
const items = id => group(id).map(f => f.item);

test('finds a file that nothing loads and ignores the ones that are loaded', () => {
    assert.deepStrictEqual(items('files'), ['services/orphan.js']);
    assert.strictEqual(group('files')[0].severity, 'remove');
});

test('counts slash commands, skipping internal ones and subcommand names', () => {
    assert.strictEqual(result.commandsInUse, 1);
    assert.ok(group('commands').some(f => /1 of 100/.test(f.item) && /1 internal/.test(f.reason)));
});

test('reports tables that nothing uses and tables that are only written to', () => {
    assert.deepStrictEqual(items('tables').sort(), ['dead_table', 'tracker_table']);
    assert.strictEqual(group('tables').find(f => f.item === 'dead_table').severity, 'remove');
    assert.match(group('tables').find(f => f.item === 'tracker_table').reason, /old tracker/);
});

test('reports emojis nothing refers to and e() calls with no file', () => {
    assert.ok(items('emojis').includes('oscar_idle'));
    assert.ok(!items('emojis').includes('oscar_star'));
    assert.ok(items('emojis').includes("e('nope')"));
});

test('reports unused packages, broken test requires, stale docs and old names', () => {
    assert.deepStrictEqual(items('packages'), ['ghost']);
    assert.strictEqual(items('tests').length, 1);
    assert.deepStrictEqual(items('docs'), ['README.md: /gone']);
    assert.deepStrictEqual(items('legacy'), ['notes.txt'], 'CHANGES.md is history and is left alone');
});

test('the readable report and the one line summary say what was found', () => {
    const text = render(result);
    assert.match(text, /services\/orphan\.js/);
    assert.match(text, /Nothing is deleted or changed/);
    assert.match(oneLine(result), /1 unused file/);
});

test('the audit never changes the project', () => {
    const before = fs.readdirSync(path.join(root, 'services')).sort();
    runAudit(root);
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'services')).sort(), before);
});

test('the audit runs on the real project and finds the command count', () => {
    const real = runAudit(path.join(__dirname, '..'));
    assert.ok(real.commandsInUse > 0 && real.commandsInUse <= 95);
    assert.ok(real.groups.length >= 8);
});

console.log(`\n${passed} passed`);
