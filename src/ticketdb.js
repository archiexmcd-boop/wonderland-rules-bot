const { raw: db } = require('./db');

const q = {
  getCfg: db.prepare('SELECT * FROM ticket_config WHERE guild_id = ?'),
  insCfg: db.prepare('INSERT OR IGNORE INTO ticket_config (guild_id) VALUES (?)'),
  setCfg: db.prepare(`UPDATE ticket_config SET category_id = ?, log_channel_id = ?, staff_role_ids = ?,
    panel_channel_id = ?, panel_message_id = ? WHERE guild_id = ?`),
  insert: db.prepare('INSERT INTO tickets (guild_id,user_id,category,subject,created_at) VALUES (?,?,?,?,?)'),
  setChannel: db.prepare('UPDATE tickets SET channel_id = ? WHERE id = ?'),
  del: db.prepare('DELETE FROM tickets WHERE id = ?'),
  byChannel: db.prepare('SELECT * FROM tickets WHERE channel_id = ?'),
  byId: db.prepare('SELECT * FROM tickets WHERE id = ?'),
  openCount: db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND status = 'open'"),
  openList: db.prepare("SELECT * FROM tickets WHERE guild_id = ? AND status = 'open'"),
  closing: db.prepare("SELECT * FROM tickets WHERE guild_id = ? AND status = 'closed' AND channel_id IS NOT NULL"),
  claim: db.prepare("UPDATE tickets SET claimed_by = ? WHERE id = ? AND status = 'open'"),
  close: db.prepare(`UPDATE tickets SET status='closed', closed_at=?, closed_by=?, close_reason=?
    WHERE id = ? AND status='open'`),
  clearChannel: db.prepare('UPDATE tickets SET channel_id = NULL WHERE id = ?'),
};

function getConfig(guildId) {
  q.insCfg.run(guildId);
  return q.getCfg.get(guildId);
}

module.exports = {
  getConfig,
  saveConfig: (g, c) => q.setCfg.run(c.category_id ?? null, c.log_channel_id ?? null, c.staff_role_ids ?? '',
    c.panel_channel_id ?? null, c.panel_message_id ?? null, g),
  createTicket: (g, u, cat, subject) => Number(q.insert.run(g, u, cat, subject, Date.now()).lastInsertRowid),
  setChannel: (id, ch) => q.setChannel.run(ch, id),
  deleteTicket: (id) => q.del.run(id),
  byChannel: (ch) => q.byChannel.get(ch),
  byId: (id) => q.byId.get(id),
  openCount: (g, u) => q.openCount.get(g, u).n,
  openTickets: (g) => q.openList.all(g),
  closedWithChannel: (g) => q.closing.all(g),
  claim: (id, user) => q.claim.run(user, id).changes > 0,
  // returns true only for the call that actually closed it (idempotent under races)
  close: (id, by, reason) => q.close.run(Date.now(), by, reason || null, id).changes > 0,
  clearChannel: (id) => q.clearChannel.run(id),
};
