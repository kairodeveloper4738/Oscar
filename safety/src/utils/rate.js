// Tiny sliding-window counter kept in memory.
const buckets = new Map(); // key -> [{ t, n }]

// Adds `amount` to the bucket and returns the total inside the last `windowMs`.
function add(key, amount, windowMs, now = Date.now()) {
  const arr = (buckets.get(key) || []).filter(e => now - e.t < windowMs);
  arr.push({ t: now, n: amount });
  buckets.set(key, arr);
  return arr.reduce((sum, e) => sum + e.n, 0);
}

function reset(key) {
  buckets.delete(key);
}

// Drop buckets nobody has touched for a while so memory never grows forever.
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of buckets) {
    if (!arr.length || now - arr[arr.length - 1].t > 3 * 60 * 60 * 1000) buckets.delete(k);
  }
}, 10 * 60 * 1000);
sweeper.unref();

module.exports = { add, reset };
