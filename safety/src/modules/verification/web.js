const http = require('http');
const env = require('../../utils/env');
const verification = require('./index');

// Tiny built-in web server (no extra packages) for "web" verification mode.
//   GET /verify/<token>          landing page that explains what is stored, then sends the visitor to Discord login
//   GET /callback?code&state     Discord sends the visitor back here; this is where the IP is read
// A Discord bot can never see a member's IP by itself. A web page can, because the visitor's browser connects to it.

const hits = new Map(); // ip -> [timestamps]  (very small rate limiter)
setInterval(() => hits.clear(), 5 * 60_000).unref();

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function clientIp(req) {
  let ip;
  if (env.trustProxy) {
    ip = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  }
  ip = ip || req.socket.remoteAddress || '';
  return ip.replace(/^::ffff:/, '');
}

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 40;
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:#0f1117;color:#e6e8ee;font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.card{width:100%;max-width:460px;background:#171a23;border:1px solid #262b39;border-radius:20px;padding:32px 28px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4)}
.badge{width:76px;height:76px;margin:0 auto 18px;border-radius:24px;display:grid;place-items:center;background:linear-gradient(#818cf8,#4338ca)}
.badge.ok{background:linear-gradient(#4ade80,#15803d)}.badge.warn{background:linear-gradient(#fcd34d,#d97706)}.badge.bad{background:linear-gradient(#fb7185,#be123c)}
h1{font-size:22px;margin:0 0 8px}p{margin:8px 0;color:#aab0c0}
.btn{display:inline-block;margin-top:18px;padding:13px 26px;border-radius:12px;background:#5865f2;color:#fff;font-weight:600;text-decoration:none}
.btn:hover{background:#4752c4}
.note{margin-top:22px;padding:14px 16px;border-radius:12px;background:#10131b;border:1px solid #232838;text-align:left;font-size:13.5px;color:#9aa1b3}
.note b{color:#d5d9e5}
small{display:block;margin-top:18px;color:#5d6477}
`;

const ICON = {
  shield: '<svg width="40" height="40" viewBox="0 0 128 128" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M64 22 L97 36 V62 C97 83 84 97 64 106 C44 97 31 83 31 62 V36 Z"/><path d="M49 64 L60 75 L80 52"/></svg>',
  ok: '<svg width="40" height="40" viewBox="0 0 128 128" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"><path d="M34 66 L56 88 L96 40"/></svg>',
  warn: '<svg width="40" height="40" viewBox="0 0 128 128" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round"><path d="M46 36 V92 M82 36 V92"/></svg>',
  bad: '<svg width="40" height="40" viewBox="0 0 128 128" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round"><path d="M40 40 L88 88 M88 40 L40 88"/></svg>',
};

function page(res, status, kind, title, body, extra = '') {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} - Oscar</title><style>${CSS}</style></head>
<body><main class="card"><div class="badge ${kind === 'shield' ? '' : kind}">${ICON[kind]}</div><h1>${esc(title)}</h1>${body}${extra}<small>Oscar</small></main></body></html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
  });
  res.end(html);
}

async function exchange(code) {
  const body = new URLSearchParams({
    client_id: env.clientId,
    client_secret: env.clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: `${env.webUrl}/callback`,
  });
  const tok = await fetch('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  }).then(r => r.json());
  if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'token exchange failed');

  const user = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${tok.access_token}` } }).then(r => r.json());

  // we only needed to know who this is: revoke the token straight away
  fetch('https://discord.com/api/v10/oauth2/token/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.clientId, client_secret: env.clientSecret, token: tok.access_token }),
  }).catch(() => {});

  if (!user.id) throw new Error('could not read the Discord user');
  return user;
}

function start(client) {
  if (!env.clientSecret || !env.webUrl) {
    console.log('Web verification is OFF (set CLIENT_SECRET and WEB_URL in .env to enable IP tracking / alt detection).');
    return null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const ip = clientIp(req);
      if (limited(ip)) return page(res, 429, 'bad', 'Slow down', '<p>Too many requests. Wait a minute and try again.</p>');
      const url = new URL(req.url, env.webUrl);

      if (req.method !== 'GET') return page(res, 405, 'bad', 'Not allowed', '<p>Method not allowed.</p>');

      // ---- landing page
      const m = /^\/verify\/([a-f0-9]{48})$/.exec(url.pathname);
      if (m) {
        const s = verification.getSession(m[1]);
        if (!s) return page(res, 410, 'bad', 'Link expired', '<p>This verification link expired or was already used.</p><p>Go back to Discord and press <b>Verify</b> again.</p>');
        const guild = client.guilds.cache.get(s.guildId);
        const auth =
          'https://discord.com/oauth2/authorize?' +
          new URLSearchParams({ client_id: env.clientId, response_type: 'code', scope: 'identify', redirect_uri: `${env.webUrl}/callback`, state: m[1] });
        return page(
          res, 200, 'shield', `Verify for ${guild?.name || 'the server'}`,
          '<p>Sign in with Discord to prove you are a real person and finish verification.</p>',
          `<a class="btn" href="${esc(auth)}">Continue with Discord</a>
<div class="note"><b>Quick and safe</b><br>We only ask for the <b>identify</b> permission, so we can't read your messages, servers, friends or email, and the login is revoked right after.<br><br><b>Security</b><br>Your Discord ID, IP address and browser type are kept for server staff only, to spot alt accounts and ban evasion.</div>`
        );
      }

      // ---- Discord sends the visitor back here
      if (url.pathname === '/callback') {
        const state = url.searchParams.get('state') || '';
        const code = url.searchParams.get('code');
        if (url.searchParams.get('error') || !code) {
          return page(res, 400, 'bad', 'Cancelled', '<p>You cancelled the login. Go back to Discord and press <b>Verify</b> to try again.</p>');
        }
        if (!verification.getSession(state)) {
          return page(res, 410, 'bad', 'Link expired', '<p>This verification link expired or was already used.</p><p>Go back to Discord and press <b>Verify</b> again.</p>');
        }
        let user;
        try {
          user = await exchange(code);
        } catch (err) {
          console.warn('[verification] oauth failed:', err.message);
          return page(res, 502, 'bad', 'Login failed', '<p>Discord login failed. Go back to Discord and press <b>Verify</b> to try again.</p>');
        }
        const r = await verification.completeWeb(state, user, ip, req.headers['user-agent'] || '', client);
        if (r.decision === 'allow') return page(res, 200, 'ok', 'You are verified!', `<p>Welcome to <b>${esc(r.guildName || 'the server')}</b>. You can close this tab and go back to Discord.</p>`);
        if (r.decision === 'hold') return page(res, 200, 'warn', 'Waiting for review', '<p>Your verification needs a quick manual check by staff. You will get access in Discord as soon as it is approved.</p>');
        if (r.decision === 'error') return page(res, 400, 'bad', 'Could not verify', `<p>${esc(r.message || 'Something went wrong.')}</p>`);
        return page(res, 403, 'bad', 'Verification failed', '<p>You could not be verified for this server.</p>');
      }

      if (url.pathname === '/') return page(res, 200, 'shield', 'Oscar', '<p>Verification service is running.</p>');
      return page(res, 404, 'bad', 'Not found', '<p>Nothing here.</p>');
    } catch (err) {
      console.error('[verification] web error:', err);
      try { page(res, 500, 'bad', 'Error', '<p>Something went wrong. Try again in a moment.</p>'); } catch {}
    }
  });

  server.listen(env.port, () => console.log(`Web verification listening on port ${env.port} -> ${env.webUrl}`));
  server.on('error', err => console.error('Web verification server error:', err.message));
  return server;
}

module.exports = { start };
