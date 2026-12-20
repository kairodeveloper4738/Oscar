// Text helpers: message normalisation + similarity (for "same / very similar message" detection).

// "Hiii!!", "hi", "HI." -> "hi".  Messages with no letters/numbers (". . .", emoji only) keep their symbols.
function normalize(raw) {
  const t = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  let core = t.replace(/[^\p{L}\p{N}]+/gu, '');
  if (!core) core = t.replace(/\s+/g, '');
  return core.replace(/(.)\1+/gsu, '$1').slice(0, 300);
}

// 1 = identical, 0 = nothing in common (Levenshtein ratio).
function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const [s, t] = a.length <= b.length ? [a, b] : [b, a];
  let prev = Array.from({ length: s.length + 1 }, (_, i) => i);
  for (let j = 1; j <= t.length; j++) {
    const cur = [j];
    for (let i = 1; i <= s.length; i++) {
      cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[s.length] / t.length;
}

function fmtSeconds(sec) {
  if (sec < 60) return `${sec} second${sec === 1 ? '' : 's'}`;
  const m = Math.round(sec / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

module.exports = { normalize, similarity, fmtSeconds };
