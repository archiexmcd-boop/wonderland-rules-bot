const { Client, GatewayIntentBits, Partials, Events, MessageFlags, PermissionFlagsBits } = require('discord.js');
const config = require('./config');
const db = require('./db');
const restrict = require('./restrict');
const verification = require('./commands');
const tickets = require('./tickets');
const fun = require('./fun');
const logger = require('./logger');
const giveaway = require('./giveaway');
const info = require('./info');
const levels = require('./levels');
const tts = require('./tts');
const commands = [...verification.commands, ...tickets.commands, ...fun.commands, ...logger.commands, ...giveaway.commands, ...info.commands, ...levels.commands, ...tts.commands];
const verificationNames = new Set(verification.commands.map((c) => c.name));

if (!config.token) { console.error('DISCORD_TOKEN is not set.'); process.exit(1); }

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildVoiceStates,
    // message text for transcripts and edit/delete logs; disable with TICKET_TRANSCRIPT_CONTENT=false
    ...(process.env.TICKET_TRANSCRIPT_CONTENT === 'false' ? [] : [GatewayIntentBits.MessageContent]),
  ],
  partials: [Partials.Message, Partials.Channel], // so deletes and edits of older messages still reach the logs
});
const inScope = (id) => !config.guildId || config.guildId === id;
const locks = new Map(); // per-user serialization
function serial(key, fn) {
  const p = (locks.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, p); p.finally(() => locks.get(key) === p && locks.delete(key));
  return p;
}

async function reconcile(guild) {
  const g = db.ensureGuild(guild.id); // first boot = installation time
  await guild.channels.fetch();
  const members = await guild.members.fetch();
  let added = 0;
  for (const m of members.values()) {
    if (m.user.bot || m.joinedTimestamp < g.enabled_at) continue; // existing members untouched
    if (!db.getMember(guild.id, m.id)) { db.setPending(guild.id, m.id); added++; await restrict.lock(guild, m.id); }
  }
  // make sure pending members have overwrites everywhere (e.g. channels created while offline)
  for (const id of db.pendingIds(guild.id)) if (members.has(id)) await restrict.lock(guild, id);
  console.log(`[ready] ${guild.name}: reconciled, ${added} newly pending`);
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  require('./avatar').syncProfile(c).catch((e) => console.warn('[avatar]', e.message));
  try {
    const guilds = [...c.guilds.cache.values()].filter((g) => inScope(g.id));
    const body = commands.map((x) => x.toJSON());
    for (const g of guilds) { await g.commands.set(body); }
    for (const g of guilds) {
      await reconcile(g).catch((e) => console.error('[reconcile]', e));
      await tickets.reconcile(g).catch((e) => console.error('[tickets:reconcile]', e));
    }
  } catch (e) { console.error('[startup]', e); }
});

client.on(Events.GuildCreate, (g) => inScope(g.id) && g.commands.set(commands.map((x) => x.toJSON())).catch(console.error));

client.on(Events.GuildMemberAdd, (m) => {
  if (!inScope(m.guild.id) || m.user.bot) return;
  db.ensureGuild(m.guild.id);
  const row = db.getMember(m.guild.id, m.id);
  if (row?.status === 'verified') return; // returning verified member stays verified
  serial(m.id, async () => { db.setPending(m.guild.id, m.id); await restrict.lock(m.guild, m.id); })
    .catch((e) => console.error('[join]', e));
});

require('./welcome').register(client, inScope);
logger.register(client, inScope);
levels.register(client, inScope);
giveaway.register(client, inScope);

client.on(Events.GuildMemberRemove, (m) => {
  if (!inScope(m.guild.id)) return;
  if (db.getMember(m.guild.id, m.id)?.status === 'pending') {
    serial(m.id, async () => { db.delMember(m.guild.id, m.id); await restrict.unlock(m.guild, m.id); })
      .catch((e) => console.error('[leave]', e));
  }
});

client.on(Events.ChannelDelete, (ch) => { try { tickets.onChannelDelete(ch); } catch (e) { console.error(e); } });

client.on(Events.ChannelCreate, (ch) => {
  if (!ch.guild || !inScope(ch.guild.id) || !ch.permissionOverwrites || tickets.isTicketChannel(ch)) return;
  (async () => {
    for (const id of db.pendingIds(ch.guild.id)) {
      if (!ch.guild.members.cache.has(id)) continue;
      await ch.permissionOverwrites.edit(id, Object.fromEntries(config.restricted.map((p) => [p, false]))).catch(() => {});
    }
  })();
});

async function handleButton(i) {
  if (!i.inGuild() || !inScope(i.guildId)) return;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const row = db.getMember(i.guildId, i.user.id);
  const g = db.getGuild(i.guildId);
  const exempt = !row && g && i.member.joinedTimestamp < g.enabled_at;
  if (exempt || row?.status === 'verified') {
    return i.editReply('You are already verified in Wonderland. Enjoy your stay.');
  }
  await serial(i.user.id, async () => {
    db.setVerified(i.guildId, i.user.id); // persist first, so a crash mid-unlock never loses it
    logger.logVerification(i.guild, i.user, 'verified');
    const failed = await restrict.unlock(i.guild, i.user.id);
    await i.editReply(failed
      ? 'You are verified, but some channels could not be updated. Please contact a staff member if you cannot chat.'
      : `You are verified. Welcome to ${config.serverName}, you can now chat throughout the server.`);
  });
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isButton() && i.customId === config.buttonId) return await handleButton(i);
    if ((i.isButton() || i.isModalSubmit()) && i.customId.startsWith('ticket:')) {
      if (!i.inGuild() || !inScope(i.guildId)) return;
      return await tickets.handleComponent(i);
    }
    if (giveaway.isGiveawayButton(i)) {
      if (!i.inGuild() || !inScope(i.guildId)) return;
      return await giveaway.handleComponent(i);
    }
    if (i.isChatInputCommand()) {
      if (!i.inGuild() || !inScope(i.guildId)) return;
      if (verificationNames.has(i.commandName)) {
        if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
          return i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
        }
        return await verification.handleCommand(i);
      }
      if (i.commandName === 'tts') return await tts.handleCommand(i);
      if (i.commandName === 'pp') return await fun.handleCommand(i);
      if (i.commandName === 'rank' || i.commandName === 'leaderboard') return await levels.handleCommand(i);
      if (i.commandName === 'level-config' || i.commandName === 'force-level') {
        if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
          return await i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
        }
        return await levels.handleCommand(i);
      }
      if (i.commandName === 'giveaway-run' || i.commandName === 'force-win' || i.commandName === 'giveaway-reset-cooldown') {
        if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
          return await i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
        }
        if (i.commandName === 'force-win') return await giveaway.handleForceWin(i);
        if (i.commandName === 'giveaway-reset-cooldown') return await giveaway.handleResetCooldown(i);
        return await giveaway.handleCommand(i);
      }
      if (i.commandName === 'info') {
        if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
          return await i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
        }
        return await info.handleCommand(i);
      }
      if (i.commandName === 'log-setup') {
        if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
          return i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
        }
        return await logger.handleCommand(i);
      }
      // ticket-setup is admin-only via Discord permissions and re-checked here; /ticket checks staff itself
      if (i.commandName === 'ticket-setup' && !i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
        return i.reply({ content: 'Only administrators can use this command.', flags: MessageFlags.Ephemeral });
      }
      return await tickets.handleCommand(i);
    }
  } catch (e) {
    console.error('[interaction]', e);
    const msg = 'Something went wrong. Please try again or contact staff.';
    try { (i.deferred || i.replied) ? await i.editReply(msg) : await i.reply({ content: msg, flags: MessageFlags.Ephemeral }); } catch {}
  }
});

client.on('error', console.error);
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
client.login(config.token);
