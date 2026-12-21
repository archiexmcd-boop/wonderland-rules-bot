const { EmbedBuilder, Events } = require('discord.js');
const config = require('./config');
const db = require('./db');

const welcomeChannelId = process.env.WELCOME_CHANNEL_ID || '1583864620978937861';
const boostChannelId = process.env.BOOST_CHANNEL_ID || welcomeChannelId;
const statsChannelId = process.env.MEMBER_STATS_CHANNEL_ID || '1583864620978937859';
const enabled = process.env.WELCOME_ENABLED !== 'false';

const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));

const WELCOME_TITLE = process.env.WELCOME_TITLE || `Welcome to ${config.serverName}`;
const WELCOME_TEXT = process.env.WELCOME_MESSAGE ||
  'Welcome to {server}, {user}. You are our **{count}** member.\n\n{rules}';
const BOOST_TITLE = process.env.BOOST_TITLE || 'Server Boosted';
const BOOST_TEXT = process.env.BOOST_MESSAGE ||
  'Thank you {user} for boosting {server}. We now have **{boosts}** boosts.';

async function send(guild, channelId, embed, userId) {
  const ch = await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased() || !ch.send) return console.warn(`[welcome] channel ${channelId} unavailable`);
  await ch.send({ embeds: [embed], allowedMentions: { users: [userId] } });
}

function base(guild, member, title, text) {
  const e = new EmbedBuilder().setColor(config.color).setTitle(title).setDescription(text)
    .setAuthor({ name: config.serverName, iconURL: guild.iconURL() || undefined })
    .setThumbnail(member.displayAvatarURL()).setFooter({ text: `${config.serverName} • Community` }).setTimestamp();
  return e;
}

async function onJoin(m) {
  const g = db.getGuild(m.guild.id);
  const rules = g?.rules_channel_id
    ? `Please read the rules in <#${g.rules_channel_id}> and click the green button to start chatting.`
    : 'Please read the server rules and verify to start chatting.';
  const text = fill(WELCOME_TEXT, {
    user: `${m}`, username: m.user.username, server: config.serverName,
    count: ordinal(m.guild.memberCount), rules,
  });
  await send(m.guild, welcomeChannelId, base(m.guild, m.user, WELCOME_TITLE, text), m.id);
}

// Rename the stats channel to the newest member and the current member count.
async function updateStats(guild, member) {
  if (!member) {
    const all = await guild.members.fetch().catch(() => guild.members.cache);
    member = [...all.values()].filter((x) => !x.user.bot).sort((a, b) => b.joinedTimestamp - a.joinedTimestamp)[0];
    if (!member) return;
  }
  const ch = await guild.channels.fetch(statsChannelId).catch(() => null);
  if (!ch?.setName) return console.warn(`[welcome] stats channel ${statsChannelId} unavailable`);
  const name = `${member.user.username} | ${guild.memberCount} members`.slice(0, 100);
  if (ch.name !== name) await ch.setName(name, 'New member joined');
}

async function onBoost(oldM, newM) {
  const text = fill(BOOST_TEXT, {
    user: `${newM}`, username: newM.user.username, server: config.serverName,
    boosts: String(newM.guild.premiumSubscriptionCount ?? 0),
  });
  await send(newM.guild, boostChannelId, base(newM.guild, newM.user, BOOST_TITLE, text), newM.id);
}

function register(client, inScope) {
  if (!enabled) return;
  client.once(Events.ClientReady, async (c) => {
    for (const g of c.guilds.cache.values()) {
      if (!inScope(g.id) || !(await g.channels.fetch(statsChannelId).catch(() => null))) continue;
      updateStats(g).catch((e) => console.error('[stats]', e));
    }
  });
  client.on(Events.GuildMemberAdd, (m) => {
    if (!inScope(m.guild.id) || m.user.bot) return;
    onJoin(m).catch((e) => console.error('[welcome]', e));
    updateStats(m.guild, m).catch((e) => console.error('[stats]', e));
  });
  client.on(Events.GuildMemberUpdate, (o, n) => {
    if (!inScope(n.guild.id) || o.partial || n.user.bot) return;
    if (!o.premiumSince && n.premiumSince) onBoost(o, n).catch((e) => console.error('[boost]', e));
  });
}

module.exports = { register, onJoin, onBoost, fill, ordinal };
