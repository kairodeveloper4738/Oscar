'use strict';

const { performance } = require('perf_hooks');

// INTERACTION TIMING (DIAGNOSTIC)
//
// Lightweight, opt-out logging used to answer one question:
// "how long did it take us to reach deferReply()?"
//
// This does NOT do any I/O of its own - it just writes a line
// to stdout via console.log, the same sink Railway already
// captures logs from. It intentionally does not go through
// utils/logger.js, since that also appends to a log file on
// disk and we want this hot-path diagnostic to stay as cheap
// as possible.
//
// Disable with:
//   INTERACTION_TIMING=off

const enabled =
    String(
        process.env.INTERACTION_TIMING || ''
    ).toLowerCase() !== 'off';

function log(message) {
    if (!enabled) {
        return;
    }

    console.log(message);
}

function now() {
    return performance.now();
}

// Milliseconds elapsed since `start` (a value previously returned
// by now()). Never logs sensitive interaction data itself - callers
// are responsible for only passing timing numbers/labels here.
function ms(start) {
    return performance.now() - start;
}

module.exports = {
    enabled,
    log,
    now,
    ms
};
