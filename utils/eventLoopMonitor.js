'use strict';

const { monitorEventLoopDelay } = require('perf_hooks');
const log = require('./logger');

// EVENT LOOP MONITOR (DIAGNOSTIC)
//
// This exists to answer a single question when we see
// DiscordAPIError[10062] "Unknown interaction": was the Node
// event loop actually blocked at the time, or was the
// interaction just genuinely stale (network delay, Discord-side
// issue, etc)?
//
// monitorEventLoopDelay() samples loop delay continuously in a
// separate native sampling thread, so reading from it does not
// itself add meaningful load to the loop it's measuring.
//
// Disable with:
//   EVENT_LOOP_MONITOR=off

const ENABLED =
    String(
        process.env.EVENT_LOOP_MONITOR || ''
    ).toLowerCase() !== 'off';

// How often we check the histogram.
const CHECK_INTERVAL_MS = 5_000;

// Sampling resolution for monitorEventLoopDelay itself.
const RESOLUTION_MS = 20;

// Only warn once the loop has been blocked long enough to
// meaningfully threaten Discord's ~3s interaction ack window.
const WARN_THRESHOLD_MS = 500;

// Never log more than once per this many ms, even if every
// check interval trips the threshold - this is a diagnostic,
// not something that should be able to spam Railway's logs
// during a sustained incident.
const MIN_LOG_INTERVAL_MS = 30_000;

let started = false;
let lastLogAt = 0;

function start() {
    if (!ENABLED || started) {
        return;
    }

    started = true;

    const histogram = monitorEventLoopDelay({
        resolution: RESOLUTION_MS
    });

    histogram.enable();

    const interval = setInterval(() => {
        try {
            // nanoseconds -> milliseconds
            const maxMs = histogram.max / 1e6;
            const p99Ms = histogram.percentile(99) / 1e6;
            const meanMs = histogram.mean / 1e6;

            if (maxMs >= WARN_THRESHOLD_MS) {
                const nowTs = Date.now();

                if (nowTs - lastLogAt >= MIN_LOG_INTERVAL_MS) {
                    lastLogAt = nowTs;

                    log.warn(
                        `[EVENT LOOP] blocked=${maxMs.toFixed(0)}ms ` +
                        `p99=${p99Ms.toFixed(0)}ms mean=${meanMs.toFixed(0)}ms`
                    );
                }
            }

            // Reset so each window reports fresh min/max/percentiles
            // instead of an ever-growing all-time max.
            histogram.reset();

        } catch (error) {
            log.error(
                'Event loop monitor check failed',
                error
            );
        }
    }, CHECK_INTERVAL_MS);

    // Don't let this diagnostic interval keep the process alive
    // on its own (e.g. during a graceful shutdown).
    interval.unref();
}

module.exports = {
    start
};
