const { EmbedBuilder, Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, ChannelType } = require('discord.js');
const config = require('./config');
const { raw: db, getMember } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS levels (
  guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0, messages INTEGER NOT NULL DEFAULT 0, last_xp_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, user_id));
CREATE INDEX IF NOT EXISTS idx_levels_rank ON levels(guild_id, xp DESC);
CREATE TABLE IF NOT EXISTS level_config (
  guild_id TEXT PRIMARY KEY, announce_channel_id TEXT, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS level_rewards (
  guild_id TEXT NOT NULL, level INTEGER NOT NULL, role_id TEXT NOT NULL, PRIMARY KEY (guild_id, level));`);

const cfg = {
  min: parseInt(process.env.XP_MIN || '15', 10),
  max: parseInt(process.env.XP_MAX || '25', 10),
  cooldownMs: parseInt(process.env.XP_COOLDOWN_SECONDS || '60', 10) * 1000,
  enabled: process.env.LEVELING_ENABLED !== 'false',
};
const OFF = 'off';

/* ---------- level math (same curve as MEE6) ---------- */

const xpToNext = (n) => 5 * n * n + 50 * n + 100; // xp needed to go from level n to n+1
function levelInfo(xp) {
  let level = 0, rest = xp;
  while (rest >= xpToNext(level)) { rest -= xpToNext(level); level++; }
  return { level, into: rest, needed: xpToNext(level) };
}
const xpForLevel = (L) => { let t = 0; for (let n = 0; n < L; n++) t += xpToNext(n); return t; }; // total xp to reach level L
const bar = (frac, len = 12) => { const f = Math.round(Math.max(0, Math.min(1, frac)) * len); return '█'.repeat(f) + '░'.repeat(len - f); };

/* ---------- storage ---------- */

const q = {
  get: db.prepare('SELECT * FROM levels WHERE guild_id = ? AND user_id = ?'),
  add: db.prepare(`INSERT INTO levels (guild_id,user_id,xp,messages,last_xp_at) VALUES (?,?,?,1,?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET xp = xp + excluded.xp, messages = messages + 1, last_xp_at = excluded.last_xp_at`),
  setXp: db.prepare(`INSERT INTO levels (guild_id,user_id,xp) VALUES (?,?,?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET xp = excluded.xp`),
  del: db.prepare('DELETE FROM levels WHERE guild_id = ? AND user_id = ?'),
  rank: db.prepare('SELECT COUNT(*) + 1 AS r FROM levels WHERE guild_id = ? AND xp > ?'),
  top: db.prepare('SELECT user_id, xp FROM levels WHERE guild_id = ? ORDER BY xp DESC, user_id LIMIT ? OFFSET ?'),
  total: db.prepare('SELECT COUNT(*) AS n FROM levels WHERE guild_id = ?'),
  getCfg: db.prepare('SELECT * FROM level_config WHERE guild_id = ?'),
  setAnnounce: db.prepare(`INSERT INTO level_config (guild_id, announce_channel_id) VALUES (?,?)
    ON CONFLICT(guild_id) DO UPDATE SET announce_channel_id = excluded.announce_channel_id`),
  setEnabled: db.prepare(`INSERT INTO level_config (guild_id, enabled) VALUES (?,?)
    ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled`),
  rewards: db.prepare('SELECT level, role_id FROM level_rewards WHERE guild_id = ? ORDER BY level'),
  addReward: db.prepare(`INSERT INTO level_rewards (guild_id, level, role_id) VALUES (?,?,?)
    ON CONFLICT(guild_id, level) DO UPDATE SET role_id = excluded.role_id`),
  delReward: db.prepare('DELETE FROM level_rewards WHERE guild_id = ? AND level = ?'),
};

/* ---------- XP engine ---------- */

const lastAward = new Map(); // `${guild}:${user}` -> ms, in-memory guard on top of the stored timestamp
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

// Returns { xp, before, after } when XP was granted, otherwise null.
function award(guildId, userId, now = Date.now(), amount = rand(cfg.min, cfg.max)) {
  const key = `${guildId}:${userId}`;
  const prev = Math.max(lastAward.get(key) || 0, q.get.get(guildId, userId)?.last_xp_at || 0);
  if (now - prev < cfg.cooldownMs) return null;
  lastAward.set(key, now);
  const before = levelInfo(q.get.get(guildId, userId)?.xp || 0).level;
  q.add.run(guildId, userId, amount, now);
  const xp = q.get.get(guildId, userId).xp;
  return { xp, amount, before, after: levelInfo(xp).level };
}

async function grantRewards(member, level) {
  const roles = q.rewards.all(member.guild.id).filter((r) => r.level <= level).map((r) => r.role_id)
    .filter((id) => member.guild.roles.cache.has(id) && !member.roles.cache.has(id));
  if (roles.length) await member.roles.add(roles, `Reached level ${level}`);
  return roles;
}

async function onMessage(m) {
  if (!cfg.enabled || !m.guild || m.author.bot || m.webhookId || !m.member) return;
  const gc = q.getCfg.get(m.guild.id);
  if (gc && !gc.enabled) return;
  if (typeof m.channel.topic === 'string' && m.channel.topic.startsWith('wonderland-ticket:')) return;
  if (getMember(m.guild.id, m.author.id)?.status === 'pending') return; // unverified members earn nothing
  const res = award(m.guild.id, m.author.id);
  if (!res || res.after === res.before) return;

  try { await grantRewards(m.member, res.after); }
  catch (e) { console.warn(`[levels] reward roles for ${m.author.id}: ${e.message}`); }

  await announce(m.guild, m.author, res.after, m.channel);
}

// Level-up message: configured channel, else the fallback channel, or nowhere when set to off.
async function announce(guild, user, level, fallback) {
  const where = q.getCfg.get(guild.id)?.announce_channel_id;
  if (where === OFF) return { ok: false, reason: 'level-up messages are off (/level-config announce)' };
  const channel = where ? await guild.channels.fetch(where).catch(() => null) : fallback;
  if (!channel?.isTextBased() || !channel.send) return { ok: false, reason: `the level-up channel ${where ? `<#${where}>` : ''} is missing or not a text channel` };
  const e = new EmbedBuilder().setColor(config.color)
    .setAuthor({ name: config.serverName, iconURL: guild.iconURL() || undefined })
    .setTitle('Level up')
    .setDescription(`${user} reached **level ${level}**.`)
    .setThumbnail(user.displayAvatarURL());
  try {
    await channel.send({ embeds: [e], allowedMentions: { users: [user.id] } });
    return { ok: true, channel };
  } catch (err) {
    console.warn(`[levels] announce: ${err.message}`);
    return { ok: false, reason: `I could not post in ${channel} (${err.message})` };
  }
}

/* ---------- commands ---------- */

const commands = [
  new SlashCommandBuilder().setName('rank').setDescription('Show your level and rank')
    .setDMPermission(false)
    .addUserOption((o) => o.setName('member').setDescription('Member to look up (default: you)')),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Show the top members by XP')
    .setDMPermission(false)
    .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  new SlashCommandBuilder().setName('force-level').setDescription("Set a member's level")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
    .addIntegerOption((o) => o.setName('level').setDescription('Level to set').setRequired(true).setMinValue(0).setMaxValue(500)),
  new SlashCommandBuilder().setName('level-config').setDescription('Configure leveling')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addSubcommand((s) => s.setName('announce').setDescription('Where level-up messages go')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel (leave empty to use the channel the member is chatting in)')
        .addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName('off').setDescription('Turn level-up messages off')))
    .addSubcommand((s) => s.setName('toggle').setDescription('Turn leveling on or off')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Earn XP').setRequired(true)))
    .addSubcommand((s) => s.setName('reward-add').setDescription('Give a role when a member reaches a level')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true).setMinValue(1).setMaxValue(500))
      .addRoleOption((o) => o.setName('role').setDescription('Role to give').setRequired(true)))
    .addSubcommand((s) => s.setName('reward-remove').setDescription('Remove a level reward')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true)))
    .addSubcommand((s) => s.setName('rewards').setDescription('List level rewards and settings'))
    .addSubcommand((s) => s.setName('set-xp').setDescription("Set a member's total XP")
      .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
      .addIntegerOption((o) => o.setName('xp').setDescription('Total XP').setRequired(true).setMinValue(0).setMaxValue(100000000)))
    .addSubcommand((s) => s.setName('reset').setDescription("Reset a member's XP")
      .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))),
];

function rankEmbed(guild, user, row) {
  const xp = row?.xp || 0;
  const { level, into, needed } = levelInfo(xp);
  const position = row ? q.rank.get(guild.id, xp).r : null;
  return new EmbedBuilder().setColor(config.color)
    .setAuthor({ name: user.username, iconURL: user.displayAvatarURL() })
    .setTitle(`${config.serverName} Rank`)
    .addFields(
      { name: 'Level', value: String(level), inline: true },
      { name: 'Rank', value: position ? `#${position}` : 'Unranked', inline: true },
      { name: 'Messages', value: String(row?.messages || 0), inline: true },
      { name: `XP  ${into} / ${needed}`, value: `\`${bar(into / needed)}\`  Total ${xp}` })
    .setFooter({ text: `${config.serverName} • Levels` });
}

async function handleCommand(i) {
  const name = i.commandName;
  if (name === 'rank') {
    const user = i.options.getUser('member') || i.user;
    if (user.bot) return i.reply({ content: 'Bots do not earn XP.', flags: MessageFlags.Ephemeral });
    return i.reply({ embeds: [rankEmbed(i.guild, user, q.get.get(i.guildId, user.id))], allowedMentions: { parse: [] } });
  }
  if (name === 'leaderboard') {
    const page = i.options.getInteger('page') || 1;
    const total = q.total.get(i.guildId).n;
    const pages = Math.max(1, Math.ceil(total / 10));
    if (page > pages) return i.reply({ content: `There are only ${pages} page${pages === 1 ? '' : 's'}.`, flags: MessageFlags.Ephemeral });
    const rows = q.top.all(i.guildId, 10, (page - 1) * 10);
    const text = rows.length
      ? rows.map((r, n) => `**${(page - 1) * 10 + n + 1}.** <@${r.user_id}>  Level ${levelInfo(r.xp).level}  (${r.xp} XP)`).join('\n')
      : 'Nobody has earned XP yet. Start chatting.';
    const e = new EmbedBuilder().setColor(config.color).setTitle(`${config.serverName} Leaderboard`)
      .setDescription(text).setFooter({ text: `Page ${page} of ${pages} • ${total} ranked members` });
    return i.reply({ embeds: [e], allowedMentions: { parse: [] } });
  }
  if (name === 'force-level') {
    const user = i.options.getUser('member'), level = i.options.getInteger('level');
    if (user.bot) return i.reply({ content: 'Bots do not earn XP.', flags: MessageFlags.Ephemeral });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const before = q.get.get(i.guildId, user.id)?.xp || 0;
    q.setXp.run(i.guildId, user.id, xpForLevel(level));
    let note = '';
    const m = await i.guild.members.fetch(user.id).catch(() => null);
    if (m) { try { await grantRewards(m, level); } catch (e) { note = ` Could not give reward roles: ${e.message}`; } }
    const prev = levelInfo(before).level;
    if (level > prev) {
      const r = await announce(i.guild, user, level, i.channel);
      note += r.ok ? ` Announced in ${r.channel}.` : ` Not announced: ${r.reason}.`;
    } else note += ` Not announced: ${user} was already level ${prev} or higher.`;
    return i.editReply({ content: `${user} is now level ${level}.${note}`, allowedMentions: { parse: [] } });
  }
  // level-config (admin; checked in index.js)
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = i.options.getSubcommand();
  if (sub === 'announce') {
    if (i.options.getBoolean('off')) { q.setAnnounce.run(i.guildId, OFF); return i.editReply('Level-up messages are off.'); }
    const ch = i.options.getChannel('channel');
    q.setAnnounce.run(i.guildId, ch?.id ?? null);
    return i.editReply(ch ? `Level-up messages go to ${ch}.` : 'Level-up messages are sent in the channel where the member is chatting.');
  }
  if (sub === 'toggle') {
    const on = i.options.getBoolean('enabled');
    q.setEnabled.run(i.guildId, on ? 1 : 0);
    return i.editReply(`Leveling is ${on ? 'on' : 'off'}.`);
  }
  if (sub === 'reward-add') {
    const role = i.options.getRole('role'), level = i.options.getInteger('level');
    if (role.managed || role.id === i.guild.id) return i.editReply('That role cannot be given as a reward.');
    if (role.position >= i.guild.members.me.roles.highest.position) {
      return i.editReply(`I cannot give ${role} because it is above my highest role. Move my role higher in Server Settings > Roles.`);
    }
    q.addReward.run(i.guildId, level, role.id);
    return i.editReply({ content: `Members reaching level ${level} get ${role}.`, allowedMentions: { parse: [] } });
  }
  if (sub === 'reward-remove') {
    const level = i.options.getInteger('level');
    return i.editReply(q.delReward.run(i.guildId, level).changes ? `Removed the level ${level} reward.` : `No reward at level ${level}.`);
  }
  if (sub === 'rewards') {
    const gc = q.getCfg.get(i.guildId);
    const rw = q.rewards.all(i.guildId).map((r) => `Level ${r.level}: <@&${r.role_id}>`).join('\n') || 'No rewards set.';
    const ann = gc?.announce_channel_id === OFF ? 'off' : gc?.announce_channel_id ? `<#${gc.announce_channel_id}>` : 'same channel';
    return i.editReply({
      content: `Leveling: ${!gc || gc.enabled ? 'on' : 'off'}\nLevel-up messages: ${ann}\nXP per message: ${cfg.min}-${cfg.max}, every ${cfg.cooldownMs / 1000}s\n\n${rw}`,
      allowedMentions: { parse: [] },
    });
  }
  const user = i.options.getUser('member');
  if (sub === 'set-xp') {
    q.setXp.run(i.guildId, user.id, i.options.getInteger('xp'));
    const lvl = levelInfo(i.options.getInteger('xp')).level;
    const m = await i.guild.members.fetch(user.id).catch(() => null);
    if (m) await grantRewards(m, lvl).catch(() => {});
    return i.editReply({ content: `${user} is now level ${lvl}.`, allowedMentions: { parse: [] } });
  }
  q.del.run(i.guildId, user.id);
  return i.editReply({ content: `Reset ${user}'s XP.`, allowedMentions: { parse: [] } });
}

function register(client, inScope) {
  client.on(Events.MessageCreate, (m) => {
    if (!m.guild || !inScope(m.guild.id)) return;
    onMessage(m).catch((e) => console.error('[levels]', e));
  });
}

module.exports = { commands, handleCommand, register, levelInfo, xpToNext, xpForLevel, award, onMessage, _cfg: cfg };
