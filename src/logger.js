const {
  AttachmentBuilder, AuditLogEvent, ChannelType, EmbedBuilder, Events, MessageFlags,
  PermissionFlagsBits, SlashCommandBuilder,
} = require('discord.js');
const config = require('./config');
const { raw: db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS log_config (
  guild_id TEXT NOT NULL, category TEXT NOT NULL, channel_id TEXT NOT NULL,
  PRIMARY KEY (guild_id, category));`);

const CATEGORIES = {
  default: 'Fallback for every category without its own channel',
  messages: 'Deleted and edited messages',
  members: 'Joins, leaves, nicknames, roles, verification',
  moderation: 'Bans, unbans, kicks, timeouts',
  server: 'Channel and role changes',
  voice: 'Voice joins, leaves and moves',
};
const OFF = 'off';
const ENV_DEFAULT = process.env.LOG_CHANNEL_ID || null;

const getRow = db.prepare('SELECT channel_id FROM log_config WHERE guild_id = ? AND category = ?');
const setRow = db.prepare(`INSERT INTO log_config (guild_id, category, channel_id) VALUES (?,?,?)
  ON CONFLICT(guild_id, category) DO UPDATE SET channel_id = excluded.channel_id`);
const delRow = db.prepare('DELETE FROM log_config WHERE guild_id = ? AND category = ?');
const allRows = db.prepare('SELECT category, channel_id FROM log_config WHERE guild_id = ?');

function channelIdFor(guildId, category) {
  const own = getRow.get(guildId, category)?.channel_id;
  if (own === OFF) return null;
  return own || getRow.get(guildId, 'default')?.channel_id || ENV_DEFAULT;
}
const isLogChannel = (guildId, id) =>
  allRows.all(guildId).some((r) => r.channel_id === id) || id === ENV_DEFAULT;

/* ---------- helpers ---------- */

const COLORS = { green: 0x57f287, red: 0xed4245, yellow: 0xfee75c, blue: 0x5865f2, grey: 0x99aab5 };
const isTicket = (c) => typeof c?.topic === 'string' && c.topic.startsWith('wonderland-ticket:');
const clip = (s, n = 1000) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
const ts = (ms, f = 'F') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const who = (u) => (u ? `${u} (${u.tag ?? u.username}, \`${u.id}\`)` : 'Unknown');

function embed(title, color, guild) {
  return new EmbedBuilder().setColor(color).setTitle(title).setTimestamp()
    .setFooter({ text: `${config.serverName} • Logs`, iconURL: guild?.iconURL() || undefined });
}

const warned = new Set();
function once(key, msg) { if (!warned.has(key)) { warned.add(key); console.log(msg); } }

// Returns { ok, reason } so callers (and /log-setup test) can see why nothing was sent.
async function post(guild, category, e, files) {
  try {
    const id = channelIdFor(guild.id, category);
    if (!id) {
      once(`none:${category}`, `[logs:${category}] dropped: no channel configured (run /log-setup set) or category is off`);
      return { ok: false, reason: 'no channel configured for this category' };
    }
    const ch = await guild.channels.fetch(id).catch((err) => { console.warn(`[logs:${category}] fetch ${id}: ${err.message}`); return null; });
    if (!ch?.isTextBased() || !ch.send) {
      once(`bad:${id}`, `[logs:${category}] dropped: channel ${id} is missing or not a text channel`);
      return { ok: false, reason: `channel ${id} is missing or not a text channel` };
    }
    await ch.send({ embeds: [e], files: files || [], allowedMentions: { parse: [] } });
    if (process.env.LOG_DEBUG === 'true') console.log(`[logs:${category}] sent "${e.data?.title}" to ${id}`);
    return { ok: true };
  } catch (err) {
    console.warn(`[logs:${category}] send failed: ${err.message}`);
    return { ok: false, reason: err.message };
  }
}

// Best effort: who did it, according to the audit log (needs View Audit Log).
async function audit(guild, type, targetId, windowMs = 10000) {
  try {
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
    const logs = await guild.fetchAuditLogs({ type, limit: 8 });
    return logs.entries.find((x) => x.target?.id === targetId && Date.now() - x.createdTimestamp < windowMs) || null;
  } catch { return null; }
}
const byLine = (entry) => (entry?.executor ? [{ name: 'By', value: who(entry.executor), inline: true }] : []);
const reasonLine = (entry, fallback) => {
  const r = entry?.reason || fallback;
  return r ? [{ name: 'Reason', value: clip(r, 500) }] : [];
};

/* ---------- command ---------- */

const command = new SlashCommandBuilder().setName('log-setup')
  .setDescription('Configure server logging')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
  .addSubcommand((s) => s.setName('set').setDescription('Send a log category to a channel')
    .addStringOption((o) => o.setName('category').setDescription('What to log').setRequired(true)
      .addChoices(...Object.keys(CATEGORIES).map((k) => ({ name: k, value: k }))))
    .addChannelOption((o) => o.setName('channel').setDescription('Where to send it').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((s) => s.setName('disable').setDescription('Stop logging a category')
    .addStringOption((o) => o.setName('category').setDescription('What to stop').setRequired(true)
      .addChoices(...Object.keys(CATEGORIES).filter((k) => k !== 'default').map((k) => ({ name: k, value: k })))))
  .addSubcommand((s) => s.setName('reset').setDescription('Remove a category setting so it uses the fallback')
    .addStringOption((o) => o.setName('category').setDescription('Category').setRequired(true)
      .addChoices(...Object.keys(CATEGORIES).map((k) => ({ name: k, value: k })))))
  .addSubcommand((s) => s.setName('test').setDescription('Send a test message to every log category'))
  .addSubcommand((s) => s.setName('status').setDescription('Show where each category is logged'));

async function handleCommand(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = i.options.getSubcommand();
  const cat = i.options.getString('category');
  if (sub === 'set') {
    const ch = i.options.getChannel('channel');
    const perms = ch.permissionsFor(i.guild.members.me);
    if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
      return i.editReply(`I need View Channel, Send Messages and Embed Links in ${ch}.`);
    }
    setRow.run(i.guildId, cat, ch.id);
    return i.editReply(`**${cat}** logs now go to ${ch}.`);
  }
  if (sub === 'disable') { setRow.run(i.guildId, cat, OFF); return i.editReply(`**${cat}** logging is off.`); }
  if (sub === 'reset') { delRow.run(i.guildId, cat); return i.editReply(`**${cat}** now follows the fallback channel.`); }
  if (sub === 'test') {
    const out = [];
    for (const k of Object.keys(CATEGORIES).filter((x) => x !== 'default')) {
      const r = await post(i.guild, k, embed('Log test', COLORS.blue, i.guild).setDescription(`Test message for the **${k}** category, sent by ${i.user}.`));
      out.push(`**${k}**: ${r.ok ? `sent to <#${channelIdFor(i.guildId, k)}>` : `not sent (${r.reason})`}`);
    }
    return i.editReply(out.join('\n'));
  }
  const lines = Object.entries(CATEGORIES).map(([k, d]) => {
    const id = k === 'default' ? (getRow.get(i.guildId, 'default')?.channel_id || ENV_DEFAULT) : channelIdFor(i.guildId, k);
    const own = getRow.get(i.guildId, k)?.channel_id;
    return `**${k}**: ${own === OFF ? 'off' : id ? `<#${id}>` : 'not set'}${k !== 'default' && !own && id ? ' (fallback)' : ''}\n${d}`;
  });
  const hasAudit = i.guild.members.me.permissions.has(PermissionFlagsBits.ViewAuditLog);
  return i.editReply(`${lines.join('\n\n')}\n\nAudit log access (to show who did something): ${hasAudit ? 'yes' : 'no, give me View Audit Log'}`);
}

/* ---------- events ---------- */

function register(client, inScope) {
  const on = (event, fn) => client.on(event, (...args) => {
    Promise.resolve().then(() => fn(...args)).catch((e) => console.warn(`[logs:${event}]`, e.message));
  });
  const watch = (g) => g && inScope(g.id);
  if (process.env.LOG_DEBUG === 'true') {
    for (const ev of [Events.MessageDelete, Events.MessageUpdate, Events.GuildMemberAdd, Events.GuildMemberRemove]) {
      client.on(ev, () => console.log(`[logs:debug] received ${ev}`));
    }
  }
  client.once(Events.ClientReady, () => {
    for (const g of client.guilds.cache.values()) {
      if (!inScope(g.id)) continue;
      const cfg = Object.keys(CATEGORIES).map((k) => `${k}=${getRow.get(g.id, k)?.channel_id || '-'}`).join(' ');
      console.log(`[logs] ${g.name}: ${cfg} fallback=${ENV_DEFAULT || '-'}`);
    }
  });

  on(Events.MessageDelete, async (m) => {
    if (!watch(m.guild) || m.author?.bot || isLogChannel(m.guild.id, m.channelId) || isTicket(m.channel)) return; // ticket chats stay private to the ticket
    const e = embed('Message deleted', COLORS.red, m.guild)
      .addFields(
        { name: 'Author', value: m.author ? who(m.author) : 'Unknown (message was not cached)', inline: true },
        { name: 'Channel', value: `<#${m.channelId}>`, inline: true },
        { name: 'Content', value: clip(m.content) || (m.partial ? '*Not cached*' : '*No text*') });
    const att = [...(m.attachments?.values() || [])].map((a) => a.url);
    if (att.length) e.addFields({ name: 'Attachments', value: clip(att.join('\n')) });
    e.addFields({ name: 'Message ID', value: `\`${m.id}\``, inline: true });
    await post(m.guild, 'messages', e);
  });

  on(Events.MessageBulkDelete, async (messages, channel) => {
    if (!watch(channel.guild) || isLogChannel(channel.guild.id, channel.id) || isTicket(channel)) return;
    const list = [...messages.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const text = list.map((m) => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author?.tag ?? 'unknown'}: ${m.content || '(not cached / no text)'}`).join('\n');
    const e = embed('Messages purged', COLORS.red, channel.guild)
      .addFields({ name: 'Channel', value: `${channel}`, inline: true }, { name: 'Count', value: String(messages.size), inline: true });
    await post(channel.guild, 'messages', e, text ? [new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: 'purged-messages.txt' })] : []);
  });

  on(Events.MessageUpdate, async (o, n) => {
    if (!watch(n.guild) || n.author?.bot || isLogChannel(n.guild.id, n.channelId) || isTicket(n.channel)) return;
    if (n.content == null || o.content === n.content) return; // embeds loading or no content intent
    const e = embed('Message edited', COLORS.yellow, n.guild)
      .setURL(n.url)
      .addFields(
        { name: 'Author', value: n.author ? who(n.author) : 'Unknown', inline: true },
        { name: 'Channel', value: `<#${n.channelId}>`, inline: true },
        { name: 'Before', value: o.content ? clip(o.content) : '*Not cached*' },
        { name: 'After', value: clip(n.content) || '*No text*' },
        { name: 'Jump', value: `[Go to message](${n.url})`, inline: true });
    await post(n.guild, 'messages', e);
  });

  on(Events.GuildMemberAdd, async (m) => {
    if (!watch(m.guild)) return;
    const ageDays = Math.floor((Date.now() - m.user.createdTimestamp) / 86400000);
    const e = embed(m.user.bot ? 'Bot added' : 'Member joined', COLORS.green, m.guild)
      .setThumbnail(m.user.displayAvatarURL())
      .addFields(
        { name: 'Member', value: who(m.user) },
        { name: 'Account created', value: `${ts(m.user.createdTimestamp)} (${ts(m.user.createdTimestamp, 'R')})`, inline: true },
        { name: 'Member count', value: String(m.guild.memberCount), inline: true });
    if (ageDays < 7) e.addFields({ name: 'Warning', value: `New account, only ${ageDays} day${ageDays === 1 ? '' : 's'} old.` });
    await post(m.guild, 'members', e);
  });

  on(Events.GuildMemberRemove, async (m) => {
    if (!watch(m.guild)) return;
    const kick = await audit(m.guild, AuditLogEvent.MemberKick, m.id, 8000);
    const roles = m.roles?.cache?.filter((r) => r.id !== m.guild.id).map((r) => `${r}`).join(' ');
    const e = embed(kick ? 'Member kicked' : 'Member left', kick ? COLORS.red : COLORS.grey, m.guild)
      .setThumbnail(m.user.displayAvatarURL())
      .addFields({ name: 'Member', value: who(m.user) },
        ...(m.joinedTimestamp ? [{ name: 'Joined', value: ts(m.joinedTimestamp, 'R'), inline: true }] : []),
        ...(roles ? [{ name: 'Roles', value: clip(roles, 500) }] : []),
        ...byLine(kick), ...reasonLine(kick));
    await post(m.guild, kick ? 'moderation' : 'members', e);
  });

  on(Events.GuildMemberUpdate, async (o, n) => {
    if (!watch(n.guild) || o.partial) return;
    if (o.nickname !== n.nickname) {
      await post(n.guild, 'members', embed('Nickname changed', COLORS.blue, n.guild).addFields(
        { name: 'Member', value: who(n.user) },
        { name: 'Before', value: o.nickname || '*None*', inline: true }, { name: 'After', value: n.nickname || '*None*', inline: true }));
    }
    const added = n.roles.cache.filter((r) => !o.roles.cache.has(r.id));
    const removed = o.roles.cache.filter((r) => !n.roles.cache.has(r.id));
    if (added.size || removed.size) {
      const entry = await audit(n.guild, AuditLogEvent.MemberRoleUpdate, n.id, 8000);
      await post(n.guild, 'members', embed('Roles updated', COLORS.blue, n.guild).addFields(
        { name: 'Member', value: who(n.user) },
        ...(added.size ? [{ name: 'Added', value: added.map((r) => `${r}`).join(' '), inline: true }] : []),
        ...(removed.size ? [{ name: 'Removed', value: removed.map((r) => `${r}`).join(' '), inline: true }] : []),
        ...byLine(entry)));
    }
    if (o.communicationDisabledTimestamp !== n.communicationDisabledTimestamp) {
      const on_ = n.communicationDisabledTimestamp && n.communicationDisabledTimestamp > Date.now();
      const entry = await audit(n.guild, AuditLogEvent.MemberUpdate, n.id, 8000);
      await post(n.guild, 'moderation', embed(on_ ? 'Member timed out' : 'Timeout removed', on_ ? COLORS.red : COLORS.green, n.guild).addFields(
        { name: 'Member', value: who(n.user) },
        ...(on_ ? [{ name: 'Until', value: `${ts(n.communicationDisabledTimestamp)} (${ts(n.communicationDisabledTimestamp, 'R')})`, inline: true }] : []),
        ...byLine(entry), ...reasonLine(entry)));
    }
  });

  on(Events.GuildBanAdd, async (b) => {
    if (!watch(b.guild)) return;
    const entry = await audit(b.guild, AuditLogEvent.MemberBanAdd, b.user.id);
    await post(b.guild, 'moderation', embed('Member banned', COLORS.red, b.guild)
      .setThumbnail(b.user.displayAvatarURL())
      .addFields({ name: 'Member', value: who(b.user) }, ...byLine(entry), ...reasonLine(entry, b.reason)));
  });

  on(Events.GuildBanRemove, async (b) => {
    if (!watch(b.guild)) return;
    const entry = await audit(b.guild, AuditLogEvent.MemberBanRemove, b.user.id);
    await post(b.guild, 'moderation', embed('Member unbanned', COLORS.green, b.guild)
      .addFields({ name: 'Member', value: who(b.user) }, ...byLine(entry)));
  });

  const chanKind = (c) => ChannelType[c.type] ?? 'channel';
  on(Events.ChannelCreate, async (c) => {
    if (!watch(c.guild)) return;
    if (typeof c.topic === 'string' && c.topic.startsWith('wonderland-ticket:')) return; // tickets are tracked separately
    const entry = await audit(c.guild, AuditLogEvent.ChannelCreate, c.id);
    await post(c.guild, 'server', embed('Channel created', COLORS.green, c.guild)
      .addFields({ name: 'Channel', value: `${c} (\`${c.name}\`)`, inline: true }, { name: 'Type', value: chanKind(c), inline: true }, ...byLine(entry)));
  });
  on(Events.ChannelDelete, async (c) => {
    if (!watch(c.guild)) return;
    if (typeof c.topic === 'string' && c.topic.startsWith('wonderland-ticket:')) return;
    const entry = await audit(c.guild, AuditLogEvent.ChannelDelete, c.id);
    await post(c.guild, 'server', embed('Channel deleted', COLORS.red, c.guild)
      .addFields({ name: 'Channel', value: `\`#${c.name}\``, inline: true }, { name: 'Type', value: chanKind(c), inline: true }, ...byLine(entry)));
  });
  on(Events.GuildRoleCreate, async (r) => {
    if (!watch(r.guild)) return;
    const entry = await audit(r.guild, AuditLogEvent.RoleCreate, r.id);
    await post(r.guild, 'server', embed('Role created', COLORS.green, r.guild).addFields({ name: 'Role', value: `${r} (\`${r.name}\`)` }, ...byLine(entry)));
  });
  on(Events.GuildRoleDelete, async (r) => {
    if (!watch(r.guild)) return;
    const entry = await audit(r.guild, AuditLogEvent.RoleDelete, r.id);
    await post(r.guild, 'server', embed('Role deleted', COLORS.red, r.guild).addFields({ name: 'Role', value: `\`${r.name}\`` }, ...byLine(entry)));
  });
  on(Events.GuildRoleUpdate, async (o, n) => {
    if (!watch(n.guild)) return;
    const changes = [];
    if (o.name !== n.name) changes.push({ name: 'Name', value: `\`${o.name}\` to \`${n.name}\`` });
    if (o.permissions.bitfield !== n.permissions.bitfield) {
      const a = n.permissions.missing(o.permissions), r = o.permissions.missing(n.permissions);
      if (a.length) changes.push({ name: 'Permissions granted', value: clip(a.join(', '), 500) });
      if (r.length) changes.push({ name: 'Permissions removed', value: clip(r.join(', '), 500) });
    }
    if (!changes.length) return;
    const entry = await audit(n.guild, AuditLogEvent.RoleUpdate, n.id);
    await post(n.guild, 'server', embed('Role updated', COLORS.yellow, n.guild).addFields({ name: 'Role', value: `${n}` }, ...changes, ...byLine(entry)));
  });

  on(Events.VoiceStateUpdate, async (o, n) => {
    const guild = n.guild; if (!watch(guild) || n.member?.user.bot) return;
    if (o.channelId === n.channelId) return; // mute/deafen/stream toggles are not logged
    let title, color;
    if (!o.channelId) { title = 'Joined voice'; color = COLORS.green; }
    else if (!n.channelId) { title = 'Left voice'; color = COLORS.grey; }
    else { title = 'Moved voice channel'; color = COLORS.blue; }
    await post(guild, 'voice', embed(title, color, guild).addFields(
      { name: 'Member', value: who(n.member?.user) },
      ...(o.channelId ? [{ name: 'From', value: `<#${o.channelId}>`, inline: true }] : []),
      ...(n.channelId ? [{ name: 'To', value: `<#${n.channelId}>`, inline: true }] : [])));
  });
}

// Used by the verification system.
function logVerification(guild, user, kind, by) {
  const map = { verified: ['Member verified', COLORS.green], reset: ['Verification reset', COLORS.yellow] };
  const [title, color] = map[kind];
  return post(guild, 'members', embed(title, color, guild).addFields(
    { name: 'Member', value: who(user) }, ...(by ? [{ name: 'By', value: who(by), inline: true }] : [])));
}

module.exports = { commands: [command], handleCommand, register, logVerification, channelIdFor, CATEGORIES };
