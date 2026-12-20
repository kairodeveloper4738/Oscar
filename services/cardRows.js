'use strict';

// The lines on Oscar's welcome and goodbye cards. A server can hide any line and
// rename it from the dashboard. A line that is not mentioned stays as it always was.

const WELCOME = Object.freeze([
    { key: 'inviteSentence', label: 'Sentence about who invited them', sentence: true, sample: 'You have been invited by @Alex and it is their 3rd invite.' },
    { key: 'returnSentence', label: 'Sentence when they come back', sentence: true, sample: 'Welcome back, you were last here 2 weeks ago.' },
    { key: 'member', label: 'Member', sample: '@Sam · `123456789012345678`' },
    { key: 'created', label: 'Account created', sample: 'Mar 4, 2023 · 3 years ago' },
    { key: 'joined', label: 'Joined server', sample: 'Today at 6:30 PM · just now' },
    { key: 'newAccount', label: 'New account', sample: 'Only 2 days old' },
    { key: 'bot', label: 'Bot', sample: 'Added by @Alex · `123456789012345678`' },
    { key: 'returning', label: 'Returning member', sample: 'Left 2 times before · last time they left on their own' },
    { key: 'invitedBy', label: 'Invited by', sample: '@Alex · `123456789012345678`' },
    { key: 'inviteCode', label: 'Invite code', sample: '`aBcD123` · used 12 times' },
    { key: 'joinedThrough', label: 'Joined through', sample: 'The server\'s custom invite link' }
]);

const GOODBYE = Object.freeze([
    { key: 'stayedSentence', label: 'Sentence about how long they stayed', sentence: true, sample: 'They were a member for 3 days.' },
    { key: 'joinedViaSentence', label: 'Sentence about how they joined', sentence: true, sample: 'They originally joined through @Alex\'s invite.' },
    { key: 'removedSentence', label: 'Sentence when they were kicked or banned', sentence: true, sample: 'They were banned by @Alex.' },
    { key: 'member', label: 'Member', sample: 'Sam · `123456789012345678`' },
    { key: 'nickname', label: 'Nickname', sample: 'Sammy' },
    { key: 'created', label: 'Account created', sample: 'Mar 4, 2023 · 3 years ago' },
    { key: 'joined', label: 'Joined server', sample: 'Nov 1, 2026 · 4 weeks ago' },
    { key: 'left', label: 'Left server', sample: 'Today at 6:30 PM · just now' },
    { key: 'timeIn', label: 'Time in server', sample: '4 weeks' },
    { key: 'returning', label: 'Returning member', sample: 'Had left once before · last time on their own 2 months ago' },
    { key: 'departure', label: 'Departure', sample: 'Left on their own' },
    { key: 'moderator', label: 'Moderator', sample: '@Alex' },
    { key: 'case', label: 'Case', sample: '#42' },
    { key: 'reason', label: 'Reason', sample: 'Spamming links' },
    { key: 'invitedBy', label: 'Invited by', sample: '@Alex · `123456789012345678`' },
    { key: 'inviteCode', label: 'Invite code', sample: '`aBcD123`' },
    { key: 'theirInvites', label: 'Their invites', sample: '12 joined · 9 still here' },
    { key: 'joinedThrough', label: 'Joined through', sample: 'The server\'s custom invite link' },
    { key: 'roles', label: 'Roles', sample: '@Member @Gamer', counted: true },
    { key: 'highestRole', label: 'Highest role', sample: '@Member' },
    { key: 'activity', label: 'Activity', sample: 'Level 7 · 1,204 messages' },
    { key: 'record', label: 'Record', sample: '1 active warning · 2 cases' }
]);

const ROWS = Object.freeze({ welcome: WELCOME, goodbye: GOODBYE });
const MAX_LABEL = 40;

// A label sits inside **bold** text, so markdown and line breaks are removed.
const cleanLabel = value => String(value ?? '').replace(/[*_`~|>\\\r\n]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);

/** Keeps only known lines, with a true/false for showing and a clean label. */
function sanitize(kind, input) {
    const defs = ROWS[kind] || [];
    const out = {};
    for (const def of defs) {
        const given = input?.[def.key];
        if (!given || typeof given !== 'object') continue;
        const entry = {};
        if (given.show === false) entry.show = false;
        const label = def.sentence ? '' : cleanLabel(given.label);
        if (label && label !== def.label) entry.label = label;
        if (Object.keys(entry).length) out[def.key] = entry;
    }
    return out;
}

const isOn = (design, key) => design?.rows?.[key]?.show !== false;

/** The label to print for a line: the server's own, or the default. */
function labelOf(design, kind, key) {
    const def = (ROWS[kind] || []).find(d => d.key === key);
    return cleanLabel(design?.rows?.[key]?.label) || def?.label || key;
}

module.exports = { ROWS, MAX_LABEL, cleanLabel, sanitize, isOn, labelOf };
