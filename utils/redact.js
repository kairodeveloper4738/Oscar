'use strict';

// Removes anything that looks like a secret before text is written to a log.

const PATTERNS = [
    // Discord bot tokens: three parts separated by dots.
    [/[A-Za-z\d_-]{23,28}\.[A-Za-z\d_-]{6,7}\.[A-Za-z\d_-]{27,40}/g, '[token]'],
    // key=value or "key":"value" for common secret names.
    [/((?:client_secret|token|access_token|refresh_token|password|secret|authorization|api[_-]?key)["']?\s*[:=]\s*["']?)(?:Bearer\s+|Bot\s+)?[^\s"',&}]{6,}/gi, '$1[hidden]'],
    // Authorization headers.
    [/\b(Bearer|Bot)\s+[A-Za-z\d._~+/=-]{12,}/g, '$1 [hidden]']
];

function redact(text) {
    let out = String(text);
    for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
    return out;
}

module.exports = { redact };
