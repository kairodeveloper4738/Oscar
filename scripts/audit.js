'use strict';

// npm run audit
//
// Reads the project and prints what looks old, unused or left behind. It only
// reads files. It never deletes or changes anything, so every decision stays
// with whoever runs it.
//
//   npm run audit                 readable report
//   npm run audit -- --json       the same findings as JSON
//   npm run audit -- --usage <db> also report commands that were never used,
//                                 using a copy of the database
//   npm run audit -- --strict     exit with code 1 when anything is marked remove

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Names from old projects. Anything outside CHANGES.md that still uses one is reported.
const LEGACY_NAMES = ['cyflixel', 'cfxl'];

// Folders whose files are loaded by a directory scan instead of a require().
const LOADED_BY_SCAN = ['commands/', 'events/', 'safety/src/commands/', 'safety/src/events/'];

// Files that are entry points or tool configuration.
const ENTRY_FILES = ['index.js', 'deploy-commands.js', 'eslint.config.js'];

const SKIP_DIRS = new Set(['node_modules', '.git', '.idea', '.next', 'logs', 'coverage', 'dist']);
const COMMAND_LIMIT = 100;

const SIZE_NOTE_AT = 6000;
const SEVERITY_ORDER = { remove: 0, check: 1, note: 2 };

function walk(dir, root, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');

    // dashboard-web is a separate Next.js app with its own dependencies.
    if (rel === 'dashboard-web' || rel.startsWith('dashboard-web/')) continue;

    if (entry.isDirectory()) walk(full, root, out);
    else out.push(rel);
  }
  return out;
}

function read(root, rel) {
  try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; }
}

function resolveRequire(fromRel, spec, fileSet) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  for (const candidate of [base, `${base}.js`, `${base}.json`, `${base}/index.js`]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

const REQUIRE_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;

function finding(severity, item, reason) {
  return { severity, item, reason };
}

function runAudit(root, options = {}) {
  const all = walk(root, root);
  const fileSet = new Set(all);
  const js = all.filter(f => f.endsWith('.js'));
  const prodJs = js.filter(f => !f.startsWith('tests/'));
  const text = Object.fromEntries(js.map(f => [f, read(root, f)]));
  const groups = [];
  const add = (id, title, findings) => groups.push({ id, title, findings });

  // Requires: who loads whom, and which npm packages are used.
  const requiredBy = new Map();
  const packagesUsed = new Set();
  const brokenTestRequires = [];

  for (const file of js) {
    // A require() written inside a quoted string (test fixtures do this) is not a real require.
    const code = text[file].replace(/"[^"\n]*require\([^"\n]*"|`[^`]*require\([^`]*`/g, '""');

    for (const match of code.matchAll(REQUIRE_RE)) {
      const spec = match[1];
      if (spec.startsWith('.')) {
        const target = resolveRequire(file, spec, fileSet);
        if (target) {
          if (!requiredBy.has(target)) requiredBy.set(target, new Set());
          requiredBy.get(target).add(file);
        } else if (file.startsWith('tests/')) {
          brokenTestRequires.push(finding('check', `${file} requires ${spec}`, 'The file it points to does not exist.'));
        }
      } else if (!spec.startsWith('node:')) {
        const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
        packagesUsed.add(name);
      }
    }
  }

  // 1. Files nothing loads
  const unusedFiles = [];
  for (const file of prodJs) {
    if (ENTRY_FILES.includes(file) || file.startsWith('scripts/')) continue;
    if (LOADED_BY_SCAN.some(prefix => file.startsWith(prefix))) continue;

    const loaders = [...(requiredBy.get(file) ?? [])];
    if (loaders.some(l => !l.startsWith('tests/'))) continue;

    const base = path.posix.basename(file, '.js');
    const loose = prodJs.some(o => o !== file && new RegExp(`['"\`/]${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.js)?['"\`]`).test(text[o]));
    const testsOnly = loaders.length > 0;

    unusedFiles.push(finding(
      loose ? 'check' : 'remove',
      file,
      testsOnly
        ? 'Only tests load it. Nothing in the bot does.'
        : loose
          ? 'Nothing requires it directly, but its name appears in a string somewhere. Check before removing.'
          : 'Nothing loads it.'
    ));
  }
  add('files', 'JavaScript files that nothing loads', unusedFiles);

  // 2. Commands
  const commandFiles = js.filter(f => /^(safety\/src\/)?commands\/[^/]+\.js$/.test(f));
  const commands = [];
  for (const file of commandFiles) {
    // The main command name follows `new SlashCommandBuilder()`. Subcommands also call setName.
    const name = /SlashCommandBuilder\(\)\s*\.setName\(\s*['"]([^'"]+)['"]\s*\)/.exec(text[file])?.[1]
      ?? /ContextMenuCommandBuilder\(\)\s*\.setName\(\s*['"]([^'"]+)['"]\s*\)/.exec(text[file])?.[1]
      // Commands built by a shared factory: create('welcome') and createChannelCommand('welcome', 'welcomer-channel', ...)
      ?? /\.create\(\s*['"]([a-z0-9-]+)['"]\s*\)/.exec(text[file])?.[1]
      ?? /createChannelCommand\(\s*['"][^'"]+['"]\s*,\s*['"]([^'"]+)['"]/.exec(text[file])?.[1];
    if (!name) continue;
    commands.push({ name, file, internal: /\binternal:\s*true\b/.test(text[file]) });
  }

  const registered = new Map();
  const dupes = [];
  for (const c of commands) {
    if (registered.has(c.name)) dupes.push(c);
    else registered.set(c.name, c);
  }

  const commandFindings = [];
  for (const d of dupes) {
    const first = registered.get(d.name);
    commandFindings.push(finding('check', `/${d.name}`, `Defined in ${first.file} and ${d.file}. Only one is used.`));
  }

  const chatInput = [...registered.values()].filter(c => !c.internal);
  const internalCount = [...registered.values()].filter(c => c.internal).length;
  commandFindings.push(finding(
    chatInput.length >= COMMAND_LIMIT - 5 ? 'check' : 'note',
    `${chatInput.length} of ${COMMAND_LIMIT} global slash commands used`,
    `${internalCount} internal handler command${internalCount === 1 ? '' : 's'} are not registered. Discord allows ${COMMAND_LIMIT}.`
  ));

  // Commands that are getting close to Discord's 8000 character limit for one definition.
  for (const c of chatInput) {
    const size = (text[c.file].match(/\.set(?:Name|Description)\(\s*['"`]([^'"`]*)['"`]/g) ?? []).reduce((n, m) => n + m.replace(/^[^'"`]*['"`]/, '').length - 1, 0);
    if (size > SIZE_NOTE_AT) commandFindings.push(finding('note', `/${c.name}`, `Its definition is about ${size} characters. Discord allows 8000 for one command.`));
  }

  // The feature registry, when it exists, is the list of what Oscar offers.
  let features = [];
  try {
    const registryPath = path.join(root, 'services', 'features.js');
    if (fs.existsSync(registryPath)) {
      delete require.cache[require.resolve(registryPath)];
      features = require(registryPath).FEATURES ?? [];
    }
  } catch { /* the registry is optional */ }

  if (features.length) {
    const owned = new Set(features.flatMap(f => f.commands ?? []));
    for (const c of chatInput) {
      if (!owned.has(c.name)) commandFindings.push(finding('note', `/${c.name}`, 'Not listed under any feature in the feature registry, so the guide and setup will not mention it.'));
    }
    for (const f of features) {
      for (const name of f.commands ?? []) {
        if (!registered.has(name)) commandFindings.push(finding('check', `${f.id}: /${name}`, 'The registry lists this command but no command file defines it.'));
      }
      if (!(f.commands ?? []).length && !f.autoOnly) commandFindings.push(finding('note', f.id, 'A feature with no commands.'));
    }
  }
  add('commands', 'Commands', commandFindings);

  // 3. Tables
  const tableFindings = [];
  const sqlFiles = js.filter(f => !f.startsWith('tests/'));
  const tables = new Map();
  for (const file of sqlFiles) {
    for (const m of text[file].matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)/gi)) tables.set(m[1], file);
  }
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Split each file into its top-level functions so a table can be traced to the helper that touches it.
  const chunksOf = file => {
    const source = text[file];
    const starts = [...source.matchAll(/^(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/gm)];
    return starts.map((m, i) => ({ fn: m[1], body: source.slice(m.index, starts[i + 1]?.index ?? source.length) }));
  };
  const chunks = new Map(sqlFiles.map(f => [f, chunksOf(f)]));
  const callers = (fn, exceptFile) => sqlFiles.some(f => f !== exceptFile && new RegExp(`\\b${escape(fn)}\\b`).test(text[f]));
  const calledInside = (fn, file) => (chunks.get(file) ?? []).some(c => c.fn !== fn && new RegExp(`\\b${escape(fn)}\\s*\\(`).test(c.body));

  for (const [name, definedIn] of tables) {
    const n = escape(name);
    const readRe = new RegExp(`(FROM|JOIN)\\s+${n}\\b`, 'i');
    const writeRe = new RegExp(`(INSERT\\s+(OR\\s+\\w+\\s+)?INTO|UPDATE|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+${n}\\b`, 'i');
    let reads = false;
    let writes = false;
    let live = { read: false, write: false };

    for (const file of sqlFiles) {
      const fileHasRead = readRe.test(text[file]);
      const fileHasWrite = writeRe.test(text[file]);
      if (!fileHasRead && !fileHasWrite) continue;
      reads ||= fileHasRead;
      writes ||= fileHasWrite;

      const isSchemaFile = file === definedIn || /schemaExtra|database\.js$/.test(file);
      const chunkList = chunks.get(file) ?? [];
      const touching = chunkList.filter(c => readRe.test(c.body) || writeRe.test(c.body));

      // Inline SQL in a regular file counts as use. In the database files, the helper has to be called by something.
      if (!isSchemaFile) {
        if (fileHasRead) live.read = true;
        if (fileHasWrite) live.write = true;
        continue;
      }
      for (const c of touching) {
        const used = callers(c.fn, file) || calledInside(c.fn, file);
        if (used && readRe.test(c.body)) live.read = true;
        if (used && writeRe.test(c.body)) live.write = true;
      }
    }

    if (!reads && !writes) tableFindings.push(finding('remove', name, `Created in ${definedIn}. Nothing reads or writes it.`));
    else if (!live.read && !live.write) tableFindings.push(finding('remove', name, `Created in ${definedIn}. Only helper functions that nothing calls touch it.`));
    else if (live.write && !live.read) tableFindings.push(finding('check', name, `Created in ${definedIn}. Data is written to it but nothing reads it. This looks like an old tracker.`));
    else if (live.read && !live.write) tableFindings.push(finding('check', name, `Created in ${definedIn}. It is read but nothing writes to it.`));
  }
  add('tables', 'Database tables and trackers', tableFindings);

  // 4. Settings that are never read
  const storeFindings = [];
  const storeFile = 'safety/src/utils/store.js';
  if (fileSet.has(storeFile)) {
    const block = /DEFAULTS\s*=\s*\{([\s\S]*?)\n\};/.exec(text[storeFile])?.[1] ?? '';
    const others = js.filter(f => f !== storeFile).map(f => text[f]).join('\n');
    for (const m of block.matchAll(/^\s{2}([A-Za-z0-9_]+)\s*:/gm)) {
      if (!new RegExp(`\\b${m[1]}\\b`).test(others)) storeFindings.push(finding('check', m[1], 'A saved setting with a default that no other file reads.'));
    }
  }
  add('settings', 'Settings that nothing reads', storeFindings);

  // 5. Emojis
  const emojiFindings = [];
  const emojiDir = 'assets/emojis/';
  const emojiFiles = all.filter(f => f.startsWith(emojiDir) && f.endsWith('.png')).map(f => path.posix.basename(f, '.png'));
  const emojiSet = new Set(emojiFiles);
  const prodText = prodJs.map(f => text[f]).join('\n');

  for (const name of emojiFiles) {
    const short = name.replace(/^oscar_/, '');
    const used = new RegExp(`['"\`](oscar_)?${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`).test(prodText);
    if (!used) emojiFindings.push(finding('note', name, 'No code refers to this emoji.'));
  }
  const missing = new Set();
  for (const m of prodText.matchAll(/\be\(\s*['"]([a-z0-9_]+)['"]\s*\)/g)) {
    if (emojiFiles.length && !emojiSet.has(`oscar_${m[1]}`) && !emojiSet.has(m[1])) missing.add(m[1]);
  }
  for (const name of [...missing].sort()) emojiFindings.push(finding('check', `e('${name}')`, `There is no file oscar_${name}.png, so it shows nothing.`));
  add('emojis', 'Emojis', emojiFindings);

  // 6. Packages
  const pkgFindings = [];
  let pkg = {};
  try { pkg = JSON.parse(read(root, 'package.json') || '{}'); } catch { /* ignore */ }
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    if (!packagesUsed.has(dep)) pkgFindings.push(finding('check', dep, 'Listed in package.json but nothing requires it.'));
  }
  add('packages', 'Packages', pkgFindings);

  // 7. Tests
  add('tests', 'Tests that point at missing files', brokenTestRequires);

  // 8. Documents that mention commands that do not exist
  const docFindings = [];
  const known = new Set([...registered.keys(), ...features.flatMap(f => f.commands ?? [])]);
  for (const doc of ['README.md']) {
    if (!fileSet.has(doc)) continue;
    const seen = new Set();
    for (const m of read(root, doc).matchAll(/`\/([a-z][a-z0-9-]*)/g)) {
      if (!known.has(m[1]) && !seen.has(m[1])) {
        seen.add(m[1]);
        docFindings.push(finding('check', `${doc}: /${m[1]}`, 'The document mentions a command that does not exist.'));
      }
    }
  }
  add('docs', 'Documents that mention commands that do not exist', docFindings);

  // 9. Old names
  const legacyFindings = [];
  const textFiles = all.filter(f => /\.(js|json|md|txt|env\.example)$/.test(f) && f !== 'CHANGES.md' && f !== 'package-lock.json' && f !== 'scripts/audit.js' && f !== 'tests/audit.test.js');
  for (const file of textFiles) {
    const content = js.includes(file) ? text[file] : read(root, file);
    for (const name of LEGACY_NAMES) {
      if (new RegExp(name, 'i').test(content)) legacyFindings.push(finding('check', file, `Mentions the old name "${name}".`));
    }
  }
  for (const file of all) {
    for (const name of LEGACY_NAMES) {
      if (file.toLowerCase().includes(name)) legacyFindings.push(finding('remove', file, `The file name uses the old name "${name}".`));
    }
  }
  add('legacy', 'Old project names', legacyFindings);

  // 10. Repository hygiene
  const hygiene = [];
  let tracked = [];
  if (fs.existsSync(path.join(root, '.git'))) {
    try { tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { /* git missing */ }
  }
  for (const file of tracked) {
    if (/(^|\/)\.env$/.test(file)) hygiene.push(finding('remove', file, 'An environment file is tracked by git. It can hold secrets.'));
    else if (/\.(sqlite|sqlite3|db)$/.test(file)) hygiene.push(finding('remove', file, 'A database file is tracked by git.'));
    else if (/^logs\//.test(file)) hygiene.push(finding('remove', file, 'A log file is tracked by git.'));
    try {
      const size = fs.statSync(path.join(root, file)).size;
      if (size > 1024 * 1024) hygiene.push(finding('note', file, `Large tracked file (${(size / 1024 / 1024).toFixed(1)} MB).`));
    } catch { /* deleted but still listed */ }
  }
  let todo = 0;
  for (const f of prodJs) todo += (text[f].match(/\b(TODO|FIXME)\b/g) ?? []).length;
  if (todo) hygiene.push(finding('note', `${todo} TODO or FIXME note${todo === 1 ? '' : 's'}`, 'Left in the code.'));
  add('hygiene', 'Repository', hygiene);

  // 11. Commands nobody used (needs a copy of the database)
  const usageFindings = [];
  if (options.usageDb) {
    try {
      const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
      const db = new Database(options.usageDb, { readonly: true, fileMustExist: true });
      const rows = db.prepare('SELECT command, SUM(uses) AS uses, MAX(last_used) AS last FROM command_usage GROUP BY command').all();
      db.close();
      const used = new Map(rows.map(r => [r.command, r]));
      const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
      for (const c of chatInput) {
        const row = used.get(c.name);
        if (!row) usageFindings.push(finding('check', `/${c.name}`, 'Never used in the recorded time.'));
        else if (row.last < cutoff) usageFindings.push(finding('note', `/${c.name}`, `Last used ${new Date(row.last).toISOString().slice(0, 10)}.`));
      }
    } catch (error) {
      usageFindings.push(finding('note', 'usage data', `Could not read it: ${error.message}`));
    }
    add('usage', 'Commands nobody used for 60 days', usageFindings);
  }

  const summary = { remove: 0, check: 0, note: 0 };
  for (const g of groups) {
    g.findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.item.localeCompare(b.item));
    for (const f of g.findings) summary[f.severity] += 1;
  }

  return { root, groups, summary, commandsInUse: chatInput.length, commandLimit: COMMAND_LIMIT };
}

function oneLine(result) {
  const unusedFiles = result.groups.find(g => g.id === 'files')?.findings.length ?? 0;
  const tables = result.groups.find(g => g.id === 'tables')?.findings.length ?? 0;
  return `Audit: ${unusedFiles} unused file${unusedFiles === 1 ? '' : 's'}, ${tables} table${tables === 1 ? '' : 's'} to check, ${result.commandsInUse} of ${result.commandLimit} commands used. Run npm run audit.`;
}

function render(result) {
  const lines = [];
  lines.push('Oscar audit');
  lines.push('This only reads your files. Nothing is deleted or changed.');
  lines.push('');

  for (const group of result.groups) {
    if (!group.findings.length) continue;
    lines.push(`${group.title} (${group.findings.length})`);
    for (const f of group.findings) lines.push(`  [${f.severity}] ${f.item}\n           ${f.reason}`);
    lines.push('');
  }

  const clean = result.groups.filter(g => !g.findings.length).map(g => g.title);
  if (clean.length) lines.push(`Nothing found: ${clean.join(', ')}.`, '');

  lines.push(`Summary: ${result.summary.remove} to remove, ${result.summary.check} to check, ${result.summary.note} notes.`);
  lines.push('remove = nothing uses it, check = look before you decide, note = for your information.');
  return lines.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const usageAt = args.indexOf('--usage');
  const result = runAudit(path.join(__dirname, '..'), { usageDb: usageAt >= 0 ? args[usageAt + 1] : null });

  if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else console.log(render(result));

  if (args.includes('--strict') && result.summary.remove > 0) process.exitCode = 1;
}

if (require.main === module) main(process.argv);

module.exports = { runAudit, render, oneLine, LEGACY_NAMES };
