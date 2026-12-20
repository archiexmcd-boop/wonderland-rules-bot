const { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, ChannelType } = require('discord.js');
const config = require('./config');
const { raw: db } = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const getKv = (k) => db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
const setKv = (k, v) => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

const RULES_CHANNEL_ID = process.env.INFO_RULES_CHANNEL_ID || '1583864620978937863';

const commands = [
  new SlashCommandBuilder().setName('info').setDescription('Post the welcome info message in a channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addChannelOption((o) => o.setName('channel').setDescription('Info channel').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
];

const DESCRIPTION = `**Welcome to Wonderland!** 🎮

Your place for gaming, meeting new people and having fun!

🎮 **What we offer & play:**
- ⛏️ Minecraft
- 🎮 Gaming with friends
- 💬 An active and friendly community
- ✨ Events and more!

📜 **IMPORTANT:**
Make sure to read our rules in <#${RULES_CHANNEL_ID}> before getting started!

**Enjoy your stay and welcome to Wonderland! 💜**

— **The Wonderland Team**`;

const infoEmbed = () => new EmbedBuilder().setColor(config.color).setTitle('🌸 WONDERLAND').setDescription(DESCRIPTION);

async function handleCommand(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const ch = i.options.getChannel('channel');
  const channel = await i.guild.channels.fetch(ch.id).catch(() => null);
  if (!channel?.isTextBased() || !channel.send) return i.editReply('I cannot post in that channel.');
  const key = `info:${i.guildId}`;
  const [prevChan, prevMsg] = (getKv(key) || '').split(':');
  try {
    // Re-running in the same channel updates the existing message instead of posting a duplicate.
    if (prevChan === channel.id && prevMsg) {
      const old = await channel.messages.fetch(prevMsg).catch(() => null);
      if (old?.editable) {
        await old.edit({ embeds: [infoEmbed()] });
        return i.editReply(`Updated the info message in ${channel}.`);
      }
    }
    const sent = await channel.send({ embeds: [infoEmbed()], allowedMentions: { parse: [] } });
    setKv(key, `${channel.id}:${sent.id}`);
    return i.editReply(`Posted the info message in ${channel}.`);
  } catch (e) {
    return i.editReply(`I could not post in ${channel}: ${e.message}. Check that I can view and send messages there.`);
  }
}

module.exports = { commands, handleCommand, infoEmbed };
