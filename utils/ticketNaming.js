'use strict';

// Ticket IDs: <username>-<ticket number><type code><number within the type>S<server number>
//
//   cyberflang-125gs25S2
//
// 125 is the 125th ticket in the server, counting every type. GS is the code
// for General Support and 25 is the 25th General Support ticket. S2 means the
// ticket belongs to server number 2 (the second server to add a ticket panel).
// The channel is named with the same text. Discord lowercases channel names,
// so the channel list shows cyberflang-125gs25s2.

// The types members pick from on the panel. The four appeal forms count as
// one type, since members choose "Appeal" first.
const TICKET_TYPES = [
    { key: 'general_support', label: 'General Support' },
    { key: 'bug_report', label: 'Bug Report' },
    { key: 'player_report', label: 'Player Report' },
    { key: 'appeal', label: 'Appeal' },
    { key: 'media_content_creator', label: 'Media & Content Creator' },
    { key: 'store_purchases', label: 'Store & Purchases' },
    { key: 'other_inquiries', label: 'Other Inquiries' }
];

const CODE_PATTERN = /^[a-z0-9]{2,4}$/i;
// Room for the ID inside a button ID ("oscar_fb:<id>:5"), which Discord caps at 100.
const MAX_ID_LENGTH = 85;

/** The type a ticket form belongs to ("appeal_discord_ban" is an Appeal). */
function typeOf(categoryKey) {
    return String(categoryKey).startsWith('appeal_') ? 'appeal' : String(categoryKey);
}

function labelOf(typeKey) {
    return TICKET_TYPES.find(t => t.key === typeKey)?.label ?? String(typeKey).replace(/_/g, ' ');
}

/**
 * The default code: the first letters of each word, skipping "&" and "and".
 * A one-word name uses its first two letters, so Appeal is AP.
 */
function defaultCode(typeKey) {
    const words = labelOf(typeKey).split(/[^A-Za-z0-9]+/).filter(w => w && w.toLowerCase() !== 'and');

    const code = words.length === 1
        ? words[0].slice(0, 2)
        : words.map(w => w[0]).join('').slice(0, 4);

    return code.toUpperCase();
}

function isValidCode(code) {
    return CODE_PATTERN.test(String(code ?? ''));
}

/** Letters, digits, hyphens and underscores only, so the name is valid whatever the username is. */
function cleanUsername(username) {
    const cleaned = String(username ?? '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9_]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '')
        .slice(0, 60);

    return cleaned || 'user';
}

/**
 * The ticket ID. A long username is shortened so the numbers and the server
 * number at the end are never cut off. Without a server number the ID has no
 * S part, which is how tickets looked before servers were numbered.
 */
function ticketId({ username, total, typeKey, typeNumber, code = null, serverNumber = null }) {
    const letters = (isValidCode(code) ? code : defaultCode(typeKey)).toLowerCase();
    const tail = `${total}${letters}${typeNumber}${serverNumber ? `S${serverNumber}` : ''}`;
    const room = Math.max(1, MAX_ID_LENGTH - tail.length - 1);
    const name = cleanUsername(username).slice(0, room).replace(/[-_]+$/, '') || 'user';

    return `${name}-${tail}`;
}

/** The channel name is the ticket ID in lowercase, which is how Discord stores it anyway. */
function channelName(options) {
    return ticketId(options).toLowerCase();
}

module.exports = { TICKET_TYPES, typeOf, labelOf, defaultCode, isValidCode, cleanUsername, ticketId, channelName };
