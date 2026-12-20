'use strict';

// A small in-memory rate limiter for the dashboard's HTTP routes. It keeps a
// count per key inside a time window and has no timers of its own: old keys
// are dropped as new ones arrive, so it can't grow without bound.

const MAX_KEYS = 10000;

function createLimiter({ windowMs, max, now = Date.now }) {
    const hits = new Map();

    function sweep(time) {
        for (const [key, entry] of hits) if (entry.resetAt <= time) hits.delete(key);
        // Still too many (a flood of different keys): forget the oldest ones.
        while (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value);
    }

    /** Counts one request for the key. */
    function hit(key) {
        const time = now();
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= time) {
            if (hits.size >= MAX_KEYS) sweep(time);
            entry = { count: 0, resetAt: time + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;
        return {
            allowed: entry.count <= max,
            remaining: Math.max(0, max - entry.count),
            retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - time) / 1000))
        };
    }

    return { hit, clear: () => hits.clear(), get size() { return hits.size; } };
}

/**
 * The address a request came from. Behind a proxy (Railway) the real address is
 * the last entry in X-Forwarded-For, the one the proxy added itself; earlier
 * entries can be made up by the client. Only used when TRUST_PROXY is set.
 */
function clientIp(req, env = process.env) {
    if (/^(1|true|yes)$/i.test(String(env.TRUST_PROXY || ''))) {
        const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
        if (forwarded.length) return forwarded.at(-1);
    }
    return req.socket?.remoteAddress || 'unknown';
}

module.exports = { createLimiter, clientIp };
