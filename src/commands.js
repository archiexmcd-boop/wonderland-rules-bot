const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const config = require('./config');
const db = require('./db');
const restrict = require('./restrict');
const { buildRulesMessage } = require('./embed');

const admin = (b) => b.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false);

const commands = [
  admin(new SlashCommandBuilder().setName('setup-rules').setDescription('Send the rules embed and verification button')
    .addChannelOption((o) => o.setName('channel').setDescription('Channel to post in (default: here)'))),
  admin(new SlashCommandBuilder().setName('resend-rules').setDescription('Resend the rules embed (replaces the previous one)')
    .addChannelOption((o) => o.setName('channel').setDescription('Channel to post in (default: previous location)'))),
  admin(new SlashCommandBuilder().setName('reset-verification').setDescription("Reset a member's verification")
    .addUserOption((o) => o.setName('member').setDescription('Member to reset').setRequired(true))),
  admin(new SlashCommandBuilder().setName('verification-status').setDescription('Check whether a member is verified')
    .addUserOption((o) => o.setName('member').setDescription('Member to check').setRequired(true))),
];

async function existingMessage(guild, g) {
  if (!g?.rules_channel_id || !g.rules_message_id) return null;
  const ch = await guild.channels.fetch(g.rules_channel_id).catch(() => null);
  const msg = ch ? await ch.messages.fetch(g.rules_message_id).catch(() => null) : null;
  return msg;
}

async function post(i, { replace }) {
  const g = db.ensureGuild(i.guildId);
  const old = await existingMessage(i.guild, g);
  if (old && !replace) {
    return i.editReply(`A rules message already exists: ${old.url}\nUse /resend-rules to replace it.`);
  }
  if (!old && replace && !g.rules_message_id) { /* nothing posted yet; behave like setup */ }
  const opt = i.options.getChannel('channel');
  const channel = opt || (replace && old ? old.channel : null)
    || (config.rulesChannelId && await i.guild.channels.fetch(config.rulesChannelId).catch(() => null))
    || i.channel;
  if (!channel?.isTextBased() || !channel.send) return i.editReply('That channel cannot hold messages.');
  const me = i.guild.members.me;
  if (!channel.permissionsFor(me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
    return i.editReply(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
  }
  const sent = await channel.send(buildRulesMessage(i.guild));
  db.setRules(i.guildId, channel.id, sent.id);
  if (old) await old.delete().catch(() => {});
  return i.editReply(`Rules posted in ${channel}: ${sent.url}`);
}

async function handleCommand(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  switch (i.commandName) {
    case 'setup-rules': return post(i, { replace: false });
    case 'resend-rules': return post(i, { replace: true });
    case 'verification-status': {
      const u = i.options.getUser('member');
      const row = db.getMember(i.guildId, u.id);
      const g = db.getGuild(i.guildId);
      const m = await i.guild.members.fetch(u.id).catch(() => null);
      let text;
      if (row?.status === 'verified') text = `${u} is **verified** (since <t:${Math.floor(row.verified_at / 1000)}:F>).`;
      else if (row?.status === 'pending') text = `${u} is **not verified** and cannot chat yet.`;
      else if (m && g && m.joinedTimestamp < g.enabled_at) text = `${u} joined before verification was enabled and is **exempt** (chats normally).`;
      else text = `${u} has no verification record.`;
      return i.editReply({ content: text, allowedMentions: { parse: [] } });
    }
    case 'reset-verification': {
      const u = i.options.getUser('member');
      if (u.bot) return i.editReply('Bots cannot be verified.');
      const m = await i.guild.members.fetch(u.id).catch(() => null);
      if (!m) return i.editReply('That user is not in this server.');
      db.setPending(i.guildId, u.id);
      require('./logger').logVerification(i.guild, u, 'reset', i.user);
      const failed = await restrict.lock(i.guild, u.id);
      return i.editReply({
        content: `${u}'s verification was reset. They must accept the rules again to chat.` +
          (failed ? ` (${failed} channel(s) could not be updated.)` : ''),
        allowedMentions: { parse: [] },
      });
    }
  }
}

module.exports = { commands, handleCommand };
