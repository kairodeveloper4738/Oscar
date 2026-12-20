const fs = require('fs');
const path = require('path');

// Verification records live in their own file (data/verification.json) so the IP history
// never gets mixed into the normal settings file.
//   guilds[guildId].users[userId] = { tag, createdAt, joinedAt, status, verifiedAt, via, risk, flags, ips: { ip: {first,last,count,ua,geo} }, banned }
//   guilds[guildId].ipIndex[ip]   = [userId, ...]
//   guilds[guildId].blockedIps    = [ip, ...]
//   guilds[guildId].pending       = { userId: joinedAtMs }
const file = path.join(require('../../utils/paths').DATA_DIR, 'verification.json');
let db = { guilds: {} };
let timer = null;

function load() {
  try {
    if (fs.existsSync(file)) db = { guilds: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    console.error('Failed to load verification data:', e);
  }
}

function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 500);
}

function flush() {
  clearTimeout(timer);
  timer = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('Failed to save verification data:', e);
  }
}

function guild(id) {
  if (!db.guilds[id]) db.guilds[id] = {};
  const g = db.guilds[id];
  g.users ??= {};
  g.ipIndex ??= {};
  g.blockedIps ??= [];
  g.pending ??= {};
  return g;
}

function user(guildId, userId) {
  const g = guild(guildId);
  g.users[userId] ??= { status: 'unverified', flags: [], ips: {} };
  return g.users[userId];
}

/** Remember that userId used ip. Returns true if this is the first time we see that pair. */
function recordIp(guildId, userId, ip, extra = {}) {
  const g = guild(guildId);
  const u = user(guildId, userId);
  const now = Date.now();
  const fresh = !u.ips[ip];
  u.ips[ip] = { first: u.ips[ip]?.first || now, last: now, count: (u.ips[ip]?.count || 0) + 1, ...extra };
  const list = (g.ipIndex[ip] ??= []);
  if (!list.includes(userId)) list.push(userId);
  save();
  return fresh;
}

/** Other users who have used any of the given IPs (userId -> Set of shared ips). */
function sharedWith(guildId, userId, ips) {
  const g = guild(guildId);
  const out = new Map();
  for (const ip of ips) {
    for (const other of g.ipIndex[ip] || []) {
      if (other === userId) continue;
      if (!out.has(other)) out.set(other, new Set());
      out.get(other).add(ip);
    }
  }
  return out;
}

/** Everyone linked to userId through shared IPs, following the chain (alts of alts). */
function cluster(guildId, userId, maxDepth = 3) {
  const g = guild(guildId);
  const seen = new Map([[userId, 0]]);
  let frontier = [userId];
  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const next = [];
    for (const id of frontier) {
      for (const ip of Object.keys(g.users[id]?.ips || {})) {
        for (const other of g.ipIndex[ip] || []) {
          if (!seen.has(other)) { seen.set(other, depth); next.push(other); }
        }
      }
    }
    frontier = next;
  }
  seen.delete(userId);
  return seen; // userId -> depth
}

function forget(guildId, userId) {
  const g = guild(guildId);
  const u = g.users[userId];
  if (!u) return false;
  for (const ip of Object.keys(u.ips || {})) {
    g.ipIndex[ip] = (g.ipIndex[ip] || []).filter(x => x !== userId);
    if (!g.ipIndex[ip].length) delete g.ipIndex[ip];
  }
  delete g.users[userId];
  delete g.pending[userId];
  save();
  return true;
}

process.on('exit', () => { if (timer) { clearTimeout(timer); flush(); } });

module.exports = { load, save, flush, guild, user, recordIp, sharedWith, cluster, forget };
