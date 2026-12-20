# Security

How the dashboard is protected, and what you do to keep it that way.

## Keys and secrets

- Keep `DISCORD_TOKEN`, `CLIENT_SECRET` and `DASHBOARD_SESSION_SECRET` in Railway variables only. Never put them in a file in the project, in Discord, or in a zip you share.
- `DASHBOARD_SESSION_SECRET` must be its own long random value (32 characters or more). Oscar no longer falls back to `CLIENT_SECRET`. If the variable is missing, Oscar makes a random one each start, and everyone is signed out when the bot restarts.
- The browser never receives a token or a secret. Discord's access token stays on the server and is revoked when you log out.
- Log lines are cleaned: anything that looks like a bot token, a bearer token or a secret is replaced before it is written.
- Run `npm run secrets` to scan the tracked files for tokens. Turn on the commit check once with `git config core.hooksPath .githooks`.
- If a token or secret was ever in a file you shared, reset it in the Discord Developer Portal and update Railway.

## Sign-in and sessions

- Sign in goes through Discord. Only members with Manage Server (or Administrator) in a server can see or change it, and that is checked again about every minute.
- The session cookie is `HttpOnly`, `SameSite=Lax`, and on https it is `Secure` with the `__Host-` prefix. A session lasts 8 hours of activity and at most 24 hours. One member can hold 5 sessions.
- Anti-nuke settings can only be changed by the server owner.

## Requests

- Every change needs a CSRF token and a matching `Origin`, and must be JSON. Anything else is refused.
- Everything the browser sends is checked against the real server: channels, roles, numbers, links. Pictures and links must be https.
- Requests are rate limited per address: sign-in, the public leaderboard, saving, and a tighter limit on actions that send Discord messages.
- Pages are served with a strict content policy (no inline scripts, no outside scripts), `X-Frame-Options: DENY`, HSTS, and related headers.
- The public leaderboard is off until a server turns it on, and only shows names, pictures, levels and message counts.

## Variables

| Variable | What it does |
| --- | --- |
| `DASHBOARD_SESSION_SECRET` | Signs the session cookie. Required, 32+ random characters |
| `DASHBOARD_URL` | The public address of the website. Used for the allowed origin and `/dashboard` |
| `DASHBOARD_ALLOWED_ORIGINS` | Extra addresses that may save changes, comma separated |
| `DASHBOARD_TRUST_PROXY` | `true` behind Vercel and Railway (default). `false` otherwise |
| `NODE_ENV` | Set `production` on Railway |

Found a problem? Tell the bot's owner privately, not in a public channel.
