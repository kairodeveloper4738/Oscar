function parseDuration(input){const m=String(input||'').trim().match(/^(\d+(?:\.\d+)?)(s|m|h|d|w)$/i);if(!m)return null;const n=Number(m[1]),unit=m[2].toLowerCase(),factor={s:1000,m:60000,h:3600000,d:86400000,w:604800000}[unit];return Math.floor(n*factor)}
function formatDuration(ms){let s=Math.max(0,Math.floor(ms/1000));const d=Math.floor(s/86400);s%=86400;const h=Math.floor(s/3600);s%=3600;const m=Math.floor(s/60);s%=60;return [d&&`${d}d`,h&&`${h}h`,m&&`${m}m`,s&&`${s}s`].filter(Boolean).join(' ')||'0s'}
module.exports={parseDuration,formatDuration};
