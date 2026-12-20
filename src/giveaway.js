const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, Events, MessageFlags,
  PermissionFlagsBits, SlashCommandBuilder,
} = require('discord.js');
const config = require('./config');
const { raw: db, getMember } = require('./db');

const DAY = 24 * 60 * 60 * 1000;
const DURATION_MS = DAY;  // how long a giveaway runs
const COOLDOWN_MS = DAY;  // wait after one ends before the same type can run again
const PREFIX = 'giveaway:enter:';

const TYPES = {
  discord: { label: 'Discord', prize: 'a Discord promo link', field: 'Promo link' },
  steam: { label: 'Steam', prize: 'a Steam key', field: 'Key' },
  roblox: { label: 'Roblox', prize: 'a Roblox key', field: 'Key' },
};

db.exec(`
CREATE TABLE IF NOT EXISTS giveaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT,
  type TEXT NOT NULL, prize TEXT, host_id TEXT NOT NULL,
  ends_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', winner_id TEXT);
CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (giveaway_id, user_id));`);

const q = {
  insert: db.prepare('INSERT INTO giveaways (guild_id,channel_id,type,prize,host_id,ends_at) VALUES (?,?,?,?,?,?)'),
  setMsg: db.prepare('UPDATE giveaways SET message_id = ? WHERE id = ?'),
  get: db.prepare('SELECT * FROM giveaways WHERE id = ?'),
  latest: db.prepare('SELECT * FROM giveaways WHERE guild_id = ? AND type = ? ORDER BY ends_at DESC LIMIT 1'),
  active: db.prepare("SELECT * FROM giveaways WHERE status = 'active'"),
  finish: db.prepare("UPDATE giveaways SET status = 'ended', winner_id = ?, prize = NULL, ends_at = MIN(ends_at, ?) WHERE id = ?"),
  clearCooldown: db.prepare("UPDATE giveaways SET ends_at = ends_at - ? WHERE guild_id = ? AND status = 'ended' AND ends_at + ? > ? AND (? IS NULL OR type = ?)"),
  activeOf: db.prepare("SELECT * FROM giveaways WHERE guild_id = ? AND status = 'active' ORDER BY ends_at"),
  drop: db.prepare('DELETE FROM giveaways WHERE id = ?'),
  enter: db.prepare('INSERT OR IGNORE INTO giveaway_entries (giveaway_id,user_id) VALUES (?,?)'),
  entries: db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?'),
};

const commands = [
  new SlashCommandBuilder().setName('giveaway-run').setDescription('Run a 24 hour giveaway in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addStringOption((o) => o.setName('type').setDescription('What you are giving away').setRequired(true)
      .addChoices(...Object.entries(TYPES).map(([value, t]) => ({ name: t.label, value }))))
    .addStringOption((o) => o.setName('prize').setDescription('Promo link (Discord) or key (Steam, Roblox)').setRequired(true).setMaxLength(500)),
  new SlashCommandBuilder().setName('force-win').setDescription('Test: end a running giveaway now and make a member the winner')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addUserOption((o) => o.setName('member').setDescription('Who wins').setRequired(true))
    .addStringOption((o) => o.setName('type').setDescription('Which giveaway (needed if more than one is running)')
      .addChoices(...Object.entries(TYPES).map(([value, t]) => ({ name: t.label, value })))),
  new SlashCommandBuilder().setName('giveaway-reset-cooldown').setDescription('Clear the giveaway cooldown so you can run another now')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addStringOption((o) => o.setName('type').setDescription('Only this type (default: all)')
      .addChoices(...Object.entries(TYPES).map(([value, t]) => ({ name: t.label, value })))),
];

const ts = (ms) => Math.floor(ms / 1000);
const enterButton = (id, disabled = false) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(PREFIX + id).setLabel('Enter giveaway').setStyle(ButtonStyle.Success).setDisabled(disabled));

function openEmbed(g, entries) {
  return new EmbedBuilder().setColor(config.color)
    .setTitle(`${TYPES[g.type].label} Giveaway`)
    .setDescription(`Win ${TYPES[g.type].prize}.\n\nPress the button to enter. One winner is picked at random and gets the prize in a DM.`)
    .addFields(
      { name: 'Ends', value: `<t:${ts(g.ends_at)}:R>  (<t:${ts(g.ends_at)}:f>)`, inline: true },
      { name: 'Entries', value: String(entries), inline: true },
      { name: 'Hosted by', value: `<@${g.host_id}>`, inline: true })
    .setFooter({ text: `${config.serverName} • Giveaways` });
}

function endedEmbed(g, winnerId, entries) {
  return new EmbedBuilder().setColor(config.color)
    .setTitle(`${TYPES[g.type].label} Giveaway ended`)
    .setDescription(winnerId ? `Winner: <@${winnerId}>` : 'Nobody entered, so there is no winner.')
    .addFields(
      { name: 'Entries', value: String(entries), inline: true },
      { name: 'Hosted by', value: `<@${g.host_id}>`, inline: true })
    .setFooter({ text: `${config.serverName} • Giveaways` });
}

const timers = new Map();
function schedule(client, id) {
  const g = q.get.get(id);
  if (!g || g.status !== 'active') return;
  clearTimeout(timers.get(id));
  // setTimeout caps at ~24.8 days, far above one day, but re-check in case of drift.
  const wait = Math.max(0, Math.min(g.ends_at - Date.now(), 2 ** 31 - 1));
  timers.set(id, setTimeout(() => finish(client, id).catch((e) => console.error('[giveaway]', e)), wait));
}

async function dm(user, content) {
  try { await user.send({ content }); return { ok: true }; }
  catch (e) { console.warn(`[giveaway] DM to ${user.id} failed: ${e.message}`); return { ok: false, error: e.message }; }
}

async function finish(client, id, forcedWinnerId = null) {
  timers.delete(id);
  const g = q.get.get(id);
  if (!g || g.status !== 'active') return;
  const ids = q.entries.all(id).map((r) => r.user_id);
  const guild = client.guilds.cache.get(g.guild_id);
  // Only count entrants still in the server and not still unverified.
  const eligible = [];
  for (const uid of forcedWinnerId ? [] : ids) {
    if (getMember(g.guild_id, uid)?.status === 'pending') continue;
    if (guild && !(await guild.members.fetch(uid).catch(() => null))) continue;
    eligible.push(uid);
  }
  const winnerId = forcedWinnerId || (eligible.length ? eligible[Math.floor(Math.random() * eligible.length)] : null);
  const prize = g.prize;
  q.finish.run(winnerId, Date.now(), id); // the prize is wiped from the database as soon as the giveaway ends

  const host = await client.users.fetch(g.host_id).catch(() => null);
  const t = TYPES[g.type];
  let delivered = false, winnerErr = null, hostOk = null;
  if (winnerId) {
    const winner = await client.users.fetch(winnerId).catch(() => null);
    const r = winner ? await dm(winner, `You won the ${t.label} giveaway in ${config.serverName}.\n\n${t.field}: ${prize}`) : { ok: false, error: 'user not found' };
    delivered = r.ok; winnerErr = r.error;
  }
  if (host && (!winnerId || !delivered)) {
    hostOk = (await dm(host, winnerId
      ? `The ${t.label} giveaway winner <@${winnerId}> has DMs closed, so I could not send the prize. Send it to them yourself.\n\n${t.field}: ${prize}`
      : `Nobody entered your ${t.label} giveaway. Here is the prize back.\n\n${t.field}: ${prize}`)).ok;
  }
  const result = { winnerId, delivered, winnerErr, hostOk, prize: delivered || hostOk ? null : prize };

  const channel = await client.channels.fetch(g.channel_id).catch(() => null);
  if (!channel?.isTextBased()) return result;
  if (g.message_id) {
    const msg = await channel.messages.fetch(g.message_id).catch(() => null);
    await msg?.edit({ embeds: [endedEmbed(g, winnerId, ids.length)], components: [enterButton(id, true)] }).catch(() => {});
  }
  await channel.send({
    content: winnerId
      ? `Congratulations <@${winnerId}>, you won the ${t.label} giveaway. ${delivered ? 'Check your DMs for the prize.' : 'Your DMs are closed, so a host will get it to you.'}`
      : `The ${t.label} giveaway ended with no entries.`,
    allowedMentions: winnerId ? { users: [winnerId] } : { parse: [] },
    reply: g.message_id ? { messageReference: g.message_id, failIfNotExists: false } : undefined,
  }).catch((e) => console.warn(`[giveaway] announce: ${e.message}`));
  return result;
}

async function handleCommand(i) {
  // Reply privately and post publicly with channel.send, so the prize never shows in the channel.
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const type = i.options.getString('type');
  const prize = i.options.getString('prize').trim();
  if (type === 'discord' && !/^https?:\/\/\S+$/i.test(prize)) {
    return i.editReply('For a Discord giveaway the prize must be the promo link, starting with https://.');
  }
  const last = q.latest.get(i.guildId, type);
  if (last) {
    if (last.status === 'active') {
      return i.editReply(`A ${TYPES[type].label} giveaway is already running. It ends <t:${ts(last.ends_at)}:R>.`);
    }
    const free = last.ends_at + COOLDOWN_MS;
    if (Date.now() < free) {
      return i.editReply(`The ${TYPES[type].label} giveaway is on cooldown. You can run another <t:${ts(free)}:R>.`);
    }
  }
  const channel = i.channel;
  if (!channel?.isTextBased() || !channel.send) return i.editReply('I cannot post in this channel.');

  const endsAt = Date.now() + DURATION_MS;
  const id = Number(q.insert.run(i.guildId, channel.id, type, prize, i.user.id, endsAt).lastInsertRowid);
  const g = q.get.get(id);
  try {
    const msg = await channel.send({ embeds: [openEmbed(g, 0)], components: [enterButton(id)], allowedMentions: { parse: [] } });
    q.setMsg.run(msg.id, id);
  } catch (e) {
    q.drop.run(id);
    return i.editReply(`I could not post in ${channel}: ${e.message}. Check that I can view and send messages there.`);
  }
  schedule(i.client, id);
  return i.editReply(`${TYPES[type].label} giveaway started. It ends <t:${ts(endsAt)}:R>, and the winner gets the prize by DM. Make sure you can receive DMs from this server in case the winner has theirs closed.`);
}

async function handleForceWin(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const user = i.options.getUser('member'), type = i.options.getString('type');
  if (user.bot) return i.editReply('A bot cannot win.');
  const running = q.activeOf.all(i.guildId).filter((g) => !type || g.type === type);
  if (!running.length) return i.editReply(type ? `No ${TYPES[type].label} giveaway is running.` : 'No giveaway is running.');
  if (running.length > 1) return i.editReply(`More than one giveaway is running (${running.map((g) => TYPES[g.type].label).join(', ')}). Pick a type.`);
  const g = running[0];
  clearTimeout(timers.get(g.id));
  const r = await finish(i.client, g.id, user.id);
  const dmNote = !r ? 'Could not finish the giveaway.'
    : r.delivered ? `The prize was sent to ${user} by DM.`
    : `I could not DM ${user} (${r.winnerErr}). ${r.hostOk ? 'I sent the prize to you by DM instead.' : `I could not DM you either, so here it is (only you can see this): ${TYPES[g.type].field}: ${r.prize}.`} Fix: Discord Settings > Privacy & Safety > turn on "Direct Messages" from server members, or open a DM with the bot first.`;
  return i.editReply({ content: `Ended the ${TYPES[g.type].label} giveaway and made ${user} the winner. ${dmNote}`, allowedMentions: { parse: [] } });
}

async function handleResetCooldown(i) {
  const type = i.options.getString('type');
  const n = q.clearCooldown.run(COOLDOWN_MS, i.guildId, COOLDOWN_MS, Date.now(), type, type).changes;
  return i.reply({
    content: n ? `Cooldown cleared${type ? ` for ${TYPES[type].label}` : ''}. You can run a giveaway now.` : 'Nothing was on cooldown.',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleComponent(i) {
  const id = Number(i.customId.slice(PREFIX.length));
  const g = q.get.get(id);
  if (!g || g.status !== 'active' || Date.now() >= g.ends_at) {
    return i.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });
  }
  if (getMember(i.guildId, i.user.id)?.status === 'pending') {
    return i.reply({ content: 'Verify in the rules channel first, then you can enter.', flags: MessageFlags.Ephemeral });
  }
  const added = q.enter.run(id, i.user.id).changes > 0;
  const count = q.entries.all(id).length;
  await i.reply({ content: added ? 'You are in. Good luck.' : 'You have already entered.', flags: MessageFlags.Ephemeral });
  if (added) i.message.edit({ embeds: [openEmbed(g, count)] }).catch(() => {});
}

const isGiveawayButton = (i) => i.isButton() && i.customId.startsWith(PREFIX);

function register(client, inScope) {
  client.once(Events.ClientReady, () => {
    for (const g of q.active.all()) if (inScope(g.guild_id)) schedule(client, g.id); // resume after a restart; overdue ones end now
  });
}

module.exports = { commands, handleCommand, handleResetCooldown, handleForceWin, handleComponent, isGiveawayButton, register, finish, TYPES };
