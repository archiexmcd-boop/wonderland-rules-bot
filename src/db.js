const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS guilds (
  guild_id TEXT PRIMARY KEY,
  enabled_at INTEGER NOT NULL,
  rules_channel_id TEXT,
  rules_message_id TEXT
);
CREATE TABLE IF NOT EXISTS ticket_config (
  guild_id TEXT PRIMARY KEY,
  category_id TEXT,
  log_channel_id TEXT,
  staff_role_ids TEXT NOT NULL DEFAULT '',
  panel_channel_id TEXT,
  panel_message_id TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  channel_id TEXT,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  claimed_by TEXT,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_by TEXT,
  close_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_tickets_channel ON tickets(channel_id);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(guild_id, user_id, status);
CREATE TABLE IF NOT EXISTS members (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','verified')),
  verified_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);`);

const q = {
  getGuild: db.prepare('SELECT * FROM guilds WHERE guild_id = ?'),
  insGuild: db.prepare('INSERT OR IGNORE INTO guilds (guild_id, enabled_at) VALUES (?, ?)'),
  setRules: db.prepare('UPDATE guilds SET rules_channel_id = ?, rules_message_id = ? WHERE guild_id = ?'),
  getMember: db.prepare('SELECT * FROM members WHERE guild_id = ? AND user_id = ?'),
  setPending: db.prepare(`INSERT INTO members (guild_id,user_id,status,verified_at,updated_at) VALUES (?,?, 'pending', NULL, ?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET status='pending', verified_at=NULL, updated_at=excluded.updated_at`),
  setVerified: db.prepare(`INSERT INTO members (guild_id,user_id,status,verified_at,updated_at) VALUES (?,?, 'verified', ?, ?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET status='verified', verified_at=excluded.verified_at, updated_at=excluded.updated_at`),
  delMember: db.prepare('DELETE FROM members WHERE guild_id = ? AND user_id = ?'),
  pending: db.prepare("SELECT user_id FROM members WHERE guild_id = ? AND status = 'pending'"),
};

module.exports = {
  raw: db,
  ensureGuild: (id) => { q.insGuild.run(id, Date.now()); return q.getGuild.get(id); },
  getGuild: (id) => q.getGuild.get(id),
  setRules: (g, c, m) => q.setRules.run(c, m, g),
  getMember: (g, u) => q.getMember.get(g, u),
  setPending: (g, u) => q.setPending.run(g, u, Date.now()),
  setVerified: (g, u) => q.setVerified.run(g, u, Date.now(), Date.now()),
  delMember: (g, u) => q.delMember.run(g, u),
  pendingIds: (g) => q.pending.all(g).map((r) => r.user_id),
};
