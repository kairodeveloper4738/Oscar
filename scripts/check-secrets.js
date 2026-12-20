'use strict';

// Looks for secrets in the files Git tracks (or is about to commit), so a token
// never reaches GitHub. Run it by hand with `npm run secrets`, or let the
// pre-commit hook run it. Exit code 1 means something was found.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

const RULES = [
    { name: 'a Discord bot token', pattern: /[A-Za-z\d_-]{23,28}\.[A-Za-z\d_-]{6,7}\.[A-Za-z\d_-]{27,40}/ },
    { name: 'a secret assigned in code', pattern: /(client_secret|session_secret|api[_-]?key|password)\s*[:=]\s*['"][A-Za-z0-9_\-./+=]{16,}['"]/i },
    { name: 'a private key', pattern: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];

// Files that are allowed to look like secrets: examples and this checker.
const SKIP = [/^\.env\.example$/, /^scripts\/check-secrets\.js$/, /^tests\//, /^utils\/redact\.js$/, /^package-lock\.json$/];

function scan(text) {
    const found = [];
    for (const rule of RULES) if (rule.pattern.test(text)) found.push(rule.name);
    return found;
}

function git(args) {
    try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return null; }
}

function filesToCheck(stagedOnly) {
    const out = git(stagedOnly ? ['diff', '--cached', '--name-only', '--diff-filter=ACM'] : ['ls-files']);
    return out === null ? null : out.split('\n').filter(Boolean);
}

function run(stagedOnly = false) {
    const problems = [];
    const files = filesToCheck(stagedOnly);
    if (files === null) { console.log('Git is not available here, so nothing was checked.'); return 0; }

    for (const file of files) {
        if (/^\.env(\.|$)/.test(path.basename(file)) && file !== '.env.example') problems.push(`${file}: an environment file must never be committed`);
        if (SKIP.some(rule => rule.test(file))) continue;
        let text;
        try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
        if (text.length > 2_000_000) continue;
        for (const name of scan(text)) problems.push(`${file}: looks like ${name}`);
    }

    if (problems.length) {
        console.error('Possible secrets found:\n' + problems.map(p => `  - ${p}`).join('\n'));
        console.error('\nRemove them, then reset the token or secret in the Discord Developer Portal, because it may already be exposed.');
        return 1;
    }
    console.log(`Checked ${files.length} file${files.length === 1 ? '' : 's'}. No secrets found.`);
    return 0;
}

if (require.main === module) process.exit(run(process.argv.includes('--staged')));
module.exports = { scan, run };
