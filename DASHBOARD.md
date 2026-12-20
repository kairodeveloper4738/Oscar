# Oscar guild dashboard

Oscar includes an optional Discord OAuth2 dashboard served by the existing HTTP server.
It is not enabled until the deployment owner configures it explicitly.

## Discord Developer Portal

1. Open the Oscar application's OAuth2 settings.
2. Add the exact redirect URI `https://YOUR_PUBLIC_HOST/oauth/callback`.
3. Keep the application client secret private.
4. The dashboard requests only `identify` and `guilds` scopes.

## Environment

Set these variables on the bot host:

```env
DASHBOARD_ENABLED=true
CLIENT_ID=your_application_id
CLIENT_SECRET=your_oauth_client_secret
DASHBOARD_REDIRECT_URI=https://YOUR_PUBLIC_HOST/oauth/callback
DASHBOARD_SESSION_SECRET=a-long-random-secret-at-least-32-bytes
```

Use HTTPS in production. The session cookie is HttpOnly, SameSite=Lax and Secure when `NODE_ENV=production`. OAuth state is single-use and time-limited. Dashboard form posts require a per-session CSRF token. Discord permissions are checked against the user's OAuth guild list, refreshed periodically, and the bot must also be installed in the selected guild. Only Manage Server or Administrator is accepted.

## Pages

Choose a server, then use the sidebar (it opens from the menu button on a phone).

- **Overview**: members, latency, uptime and which modules are on, charts of members joining and leaving, messages per day and moderation cases for the last 14 days, the most used commands, and the latest cases and setting changes. The numbers are read from what Oscar recorded and from Discord. A number Oscar does not have is left out, never filled in. Days with nothing recorded show as zero, and the counts start from when Oscar began recording them.
- **General, Welcome & goodbye, Moderation, Levels & starboard, Staff & tickets**: the server's settings. Channels and roles are picked by name. Each page saves only its own settings, so saving one page can never switch something off on another. Unsaved changes show a bar with Save and Discard, saving shows a message without reloading, and leaving the page with unsaved changes asks first.
- **Change history**: every setting change with who made it, from what to what. A change can be reverted while the setting is still as that change left it.
- **Appearance**: theme (system, dark, light), accent colour, density, reduced motion, 12 or 24 hour time and time zone. These are saved in the browser only.

Pages work without JavaScript. The script adds the unsaved-changes bar, saving without a reload, the charts and the appearance choices.

## Security

Scripts and styles are only loaded from the dashboard itself (no inline code), so the content security policy allows nothing else; server icons are the only thing loaded from Discord's image host. Every save and revert is checked on the server for a signed-in member who can manage that server, with the session's CSRF token. The overview data endpoint needs the same access.

## Limits and history

Requests are limited per address each minute: 20 sign-in attempts, 30 saves and 240 page views. Behind Railway's proxy set `TRUST_PROXY=true`, so Oscar counts the visitor's address (the last entry the proxy added to `X-Forwarded-For`) and not the proxy's own. Without it the header is ignored.

Every saved change is written to the setting history with the signed-in member's Discord ID and name, the old value and the new value (`config_history`, newest 500 per server).

## Operational notes

Sessions are held in process memory and expire after eight hours; users sign in again after a restart. Run one bot process per deployment unless you add a shared session store. The dashboard does not expose bot tokens, OAuth tokens or arbitrary SQL. It has not been penetration-tested or tested against a live Discord application in this environment; complete the OAuth setup and test with a non-production server before public rollout.
