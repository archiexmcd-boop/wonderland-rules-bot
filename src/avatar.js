const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { raw: db } = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const file = path.join(__dirname, '..', 'assets', process.env.BOT_AVATAR_FILE || 'avatar.png');

// Upload the avatar only when the file changed. Discord rate-limits avatar changes,
// so we remember the hash of what we last uploaded instead of re-uploading on every restart.
async function syncAvatar(client) {
  if (process.env.BOT_AVATAR_SYNC === 'false' || !fs.existsSync(file)) return;
  const buf = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const row = db.prepare("SELECT value FROM kv WHERE key = 'avatar_hash'").get();
  if (row?.value === hash && client.user.avatar) return;
  await client.user.setAvatar(buf);
  db.prepare("INSERT INTO kv (key, value) VALUES ('avatar_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(hash);
  console.log('[avatar] updated bot avatar');
}

module.exports = { syncAvatar };
