'use strict';

// Small security helpers for the dashboard. No dependencies, no storage:
// everything here lives in memory and is cleaned up as it goes.

const crypto = require('crypto');

/**
 * Counts requests per key in a sliding window.
 * hit() says whether one more request is allowed.
 */
class RateLimiter {
    constructor({ windowMs, max, maxKeys = 20000 }) {
        this.windowMs = windowMs;
        this.max = max;
        this.maxKeys = maxKeys;
        this.hits = new Map();
    }

    hit(key, now = Date.now()) {
        const recent = (this.hits.get(key) || []).filter(t => now - t < this.windowMs);
        if (recent.length >= this.max) {
            this.hits.set(key, recent);
            return { ok: false, retryAfter: Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)) };
        }
        recent.push(now);
        this.hits.set(key, recent);
        if (this.hits.size > this.maxKeys) this.sweep(now);
        return { ok: true, retryAfter: 0 };
    }

    sweep(now = Date.now()) {
        for (const [key, times] of this.hits) {
            if (!times.some(t => now - t < this.windowMs)) this.hits.delete(key);
        }
        // Still too many different callers: forget the oldest rather than grow without limit.
        if (this.hits.size > this.maxKeys) {
            for (const key of [...this.hits.keys()].slice(0, this.hits.size - this.maxKeys)) this.hits.delete(key);
        }
    }

    clear() { this.hits.clear(); }
}

/**
 * The caller's address. Behind Vercel and Railway the real address is the first
 * entry of X-Forwarded-For. This is only used to slow abuse down, never to let anyone in.
 */
function clientIp(req, trustProxy = true) {
    if (trustProxy) {
        const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        if (/^[0-9a-f:.]{3,45}$/i.test(forwarded)) return forwarded;
    }
    return req.socket?.remoteAddress || 'unknown';
}

const originOf = value => {
    try { return new URL(value).origin; } catch { return null; }
};

/**
 * A browser always sends Origin on a change. If it is there, it must be one of
 * the addresses the dashboard is served from. A missing Origin is allowed, since
 * that is not a browser form post, and the CSRF token still has to match.
 */
function originAllowed(req, allowed) {
    const origin = req.headers.origin;
    if (!origin) return true;
    return allowed.has(origin);
}

function allowedOrigins(env) {
    const list = new Set();
    for (const value of [env.DASHBOARD_URL, env.DASHBOARD_REDIRECT_URI, ...String(env.DASHBOARD_ALLOWED_ORIGINS || '').split(',')]) {
        const origin = value ? originOf(value.trim()) : null;
        if (origin) list.add(origin);
    }
    return list;
}

/** A session secret that is never the OAuth secret and never short. */
function sessionSecret(env, warn = () => {}) {
    const given = String(env.DASHBOARD_SESSION_SECRET || '');
    if (given.length >= 16) {
        if (given.length < 32) warn('DASHBOARD_SESSION_SECRET is shorter than 32 characters. Use a long random value.');
        return given;
    }
    warn('DASHBOARD_SESSION_SECRET is missing or too short, so a random one is used. Everyone is signed out when the bot restarts.');
    return crypto.randomBytes(48).toString('base64url');
}

const SECURITY_HEADERS = Object.freeze({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "style-src-attr 'unsafe-inline'",
        "img-src 'self' https://cdn.discordapp.com https://media.discordapp.net data:",
        "connect-src 'self'",
        "font-src 'self'",
        "object-src 'none'",
        "form-action 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'"
    ].join('; ')
});

module.exports = { RateLimiter, clientIp, originAllowed, allowedOrigins, sessionSecret, SECURITY_HEADERS };
