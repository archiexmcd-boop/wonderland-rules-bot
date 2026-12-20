const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { raw: db } = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

const DESCRIPTION = process.env.BOT_DESCRIPTION ||
  'Wonderland\'s official bot. Handles rules verification, support tickets, welcomes and boosts.\n\n' +
  'Read the rules and verify in the rules channel to start chatting. Need help? Open a ticket from the support panel.';

const getKv = (k) => db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
const setKv = (k, v) => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const hashOf = (b) => crypto.createHash('sha256').update(b).digest('hex');
const asset = (name) => path.join(__dirname, '..', 'assets', name);

// Apply each piece only when it changed. Discord rate-limits profile changes, so we remember
// what we last applied instead of re-uploading on every restart. One failure never blocks the others.
async function syncProfile(client) {
  if (process.env.BOT_AVATAR_SYNC === 'false') return;
  const steps = [
    ['avatar', async () => {
      const f = asset('avatar.png'); if (!fs.existsSync(f)) return;
      const buf = fs.readFileSync(f), h = hashOf(buf);
      if (getKv('avatar_hash') === h && client.user.avatar) return;
      await client.user.setAvatar(buf); setKv('avatar_hash', h);
    }],
    ['banner', async () => {
      const f = asset('banner.png'); if (!fs.existsSync(f)) return;
      const buf = fs.readFileSync(f), h = hashOf(buf);
      if (getKv('banner_hash') === h && client.user.banner) return;
      await client.user.setBanner(buf); setKv('banner_hash', h);
    }],
    ['description', async () => {
      const h = hashOf(DESCRIPTION);
      if (getKv('description_hash') === h) return;
      await client.application.edit({ description: DESCRIPTION.slice(0, 400) }); setKv('description_hash', h);
    }],
  ];
  for (const [name, run] of steps) {
    try { await run(); } catch (e) { console.warn(`[profile] ${name}: ${e.message}`); }
  }
  console.log('[profile] sync complete');
}

module.exports = { syncProfile, syncAvatar: syncProfile, DESCRIPTION };
