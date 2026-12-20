// Accepts both naming styles so old .env files keep working.
module.exports = {
  token: process.env.DISCORD_TOKEN || process.env.TOKEN,
  clientId: process.env.CLIENT_ID,
  debug: process.env.DEBUG === 'true',
  // Web verification (IP tracking + alt detection). All three are needed for "web" mode.
  clientSecret: process.env.CLIENT_SECRET,
  webUrl: (process.env.WEB_URL || '').replace(/\/+$/, ''), // public address of this bot, e.g. https://verify.example.com
  port: parseInt(process.env.PORT || '3000', 10),
  trustProxy: process.env.TRUST_PROXY === 'true', // true when behind nginx / Cloudflare so the real visitor IP is read from headers
};
