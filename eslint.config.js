'use strict';

// ESLint configuration (flat config, ESLint 9+)
//
// Goal: catch genuine bugs - undefined variables, unused
// variables, unreachable code, promise/async mistakes, duplicate
// logic, accidental globals - without imposing a different coding
// style on an existing, working codebase. No stylistic rules
// (quotes, semicolons, indentation) are enabled here on purpose;
// this file mixes single/double quotes and multiple indentation
// conventions already, and reformatting everything would be a
// large, risky, purely-cosmetic diff with no bug-fixing value.
//
// Run with: npm run lint

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
    {
        ignores: [
            'node_modules/**',
            'data/**',
            'logs/**',
            'database/*.sqlite',
            'database/*.sqlite-*'
        ]
    },

    js.configs.recommended,

    {
        languageOptions: {
            ecmaVersion: 2023,
            sourceType: 'commonjs',
            globals: {
                ...globals.node
            }
        },

        rules: {
            // Unused / undefined identifiers
            // Function args are commonly unused in Discord.js event
            // handlers (e.g. `(oldMember, newMember)` when only one is
            // needed) and in catch blocks (`catch (error) {}` used just
            // to swallow a rare failure) - neither is a real bug here,
            // so both are excluded to keep signal high.
            'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
            'no-undef': 'error',

            // Unreachable / dead logic
            'no-unreachable': 'error',
            'no-unreachable-loop': 'error',
            'no-duplicate-case': 'error',
            'no-fallthrough': 'error',
            'no-dupe-keys': 'error',
            'no-dupe-args': 'error',
            'no-dupe-class-members': 'error',
            'no-dupe-else-if': 'error',
            'no-constant-condition': ['error', { checkLoops: false }],

            // Promise / async mistakes
            'no-async-promise-executor': 'error',
            'no-promise-executor-return': 'warn',
            'require-atomic-updates': 'warn',

            // Accidental globals / common mistakes
            'no-implicit-globals': 'error',
            'no-const-assign': 'error',
            'no-import-assign': 'error',
            'no-self-assign': 'error',
            'no-self-compare': 'warn',
            'no-unsafe-negation': 'error',
            'no-unsafe-optional-chaining': 'error',
            'no-template-curly-in-string': 'warn',
            'valid-typeof': 'error',
            'use-isnan': 'error'
        }
    }
];
