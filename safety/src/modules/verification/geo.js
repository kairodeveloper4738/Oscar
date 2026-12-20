// Optional IP lookup (country, ISP, VPN/proxy/datacenter flags) through ip-api.com.
// Only used when /verification toggle ipLookup or blockVpn is ON. The free ip-api.com plan is for
// non-commercial use and limited to 45 requests/minute; results are cached for an hour.
const cache = new Map(); // ip -> { at, data }

function isPrivate(ip) {
  return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip);
}

async function lookupIp(ip) {
  if (!ip || isPrivate(ip)) return null;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < 3600_000) return hit.data;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,regionName,city,isp,proxy,hosting,mobile`, { signal: ctl.signal });
    clearTimeout(t);
    const j = await res.json();
    if (j.status !== 'success') return null;
    const out = { country: j.country, cc: j.countryCode, region: j.regionName, city: j.city, isp: j.isp, proxy: !!j.proxy, hosting: !!j.hosting, mobile: !!j.mobile };
    cache.set(ip, { at: Date.now(), data: out });
    return out;
  } catch {
    return null;
  }
}

module.exports = { lookupIp };
