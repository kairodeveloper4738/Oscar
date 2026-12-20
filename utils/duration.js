'use strict';

// "90m", "12h", "7d", "1d12h" -> milliseconds. Returns null for anything
// else, for zero, and for anything longer than the limit.

const UNIT_MS = { w: 604800000, d: 86400000, h: 3600000, m: 60000 };
const DEFAULT_MAX_MS = 365 * 86400000;

function parseDuration(input, maxMs = DEFAULT_MAX_MS) {
    const text = String(input ?? '').toLowerCase().replace(/\s+/g, '');
    if (!/^(?:\d+[wdhm])+$/.test(text)) return null;

    let total = 0;
    for (const [, n, unit] of text.matchAll(/(\d+)([wdhm])/g)) total += Number(n) * UNIT_MS[unit];

    return total > 0 && total <= maxMs ? total : null;
}

function formatDuration(ms) {
    const parts = [];
    let left = Math.round(ms / 60000);

    for (const [unit, size] of [['w', 10080], ['d', 1440], ['h', 60], ['m', 1]]) {
        if (left >= size) {
            parts.push(`${Math.floor(left / size)}${unit}`);
            left %= size;
        }
    }

    return parts.join(' ') || '0m';
}

module.exports = { parseDuration, formatDuration };
