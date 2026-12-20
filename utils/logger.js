const fs = require('fs');
const path = require('path');
const app = require('../config/app');
const { redact } = require('./redact');

fs.mkdirSync(app.paths.logs, { recursive: true });
const logFile = path.join(app.paths.logs, 'oscar.log');

// Keep the log file bounded on a long-running 24/7 process - otherwise
// it grows forever and can eventually fill Railway's disk. Checked
// lazily (not on every write) to avoid extra I/O per log line.
const MAX_LOG_BYTES = 10 * 1024 * 1024; // 10 MB
let lastSizeCheck = 0;

function rotateIfNeeded() {
  const now = Date.now();
  if (now - lastSizeCheck < 60_000) return; // check at most once/minute
  lastSizeCheck = now;

  try {
    const { size } = fs.statSync(logFile);
    if (size > MAX_LOG_BYTES) {
      fs.renameSync(logFile, `${logFile}.old`);
    }
  } catch {}
}

function write(level, message, meta) {
  const line = redact(`[${new Date().toISOString()}] [${level}] ${message}${meta ? ` ${safe(meta)}` : ''}`);
  console.log(line);
  rotateIfNeeded();
  // Async, fire-and-forget: a synchronous disk write on every single log
  // line would block the event loop, which matters a lot for a process
  // also handling real-time voice audio and interaction responses.
  fs.appendFile(logFile, line + '\n', () => {});
}
function safe(value) {
  if (value instanceof Error) return JSON.stringify({ name:value.name, message:value.message, stack:value.stack });
  try { return JSON.stringify(value); } catch { return String(value); }
}
module.exports = {
  info: (m,x) => write('INFO',m,x),
  warn: (m,x) => write('WARN',m,x),
  error: (m,x) => write('ERROR',m,x),
  debug: (m,x) => { if (app.environment !== 'production') write('DEBUG',m,x); },
};
