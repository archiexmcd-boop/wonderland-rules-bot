const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const config = require('./config');

const commands = [
  new SlashCommandBuilder().setName('pp').setDescription('Measure someone')
    .setDMPermission(false)
    .addUserOption((o) => o.setName('username').setDescription('Who to measure').setRequired(true)),
];

// 1-10 are common (weight 100 each). 11-20 are rare and get rarer: about 7% combined, 20 is roughly 1 in 3000.
const WEIGHTS = [
  ...Array(10).fill(100),
  22, 15, 10, 7, 5, 3.5, 2.5, 1.5, 1, 0.5, // 11..20
];
const TOTAL = WEIGHTS.reduce((a, b) => a + b, 0);

function roll(rand = Math.random) {
  let r = rand() * TOTAL;
  for (let i = 0; i < WEIGHTS.length; i++) {
    r -= WEIGHTS[i];
    if (r < 0) return i + 1;
  }
  return WEIGHTS.length;
}

const tier = (n) => (n > 15 ? 'Legendary' : n > 10 ? 'Rare' : null);

function buildEmbed(invoker, target, n) {
  const e = new EmbedBuilder().setColor(config.color)
    .setTitle(`${config.serverName}: PP Measurement`)
    .setDescription(`${invoker}: ${target} dih is **${n} inch${n === 1 ? '' : 'es'}**`)
    .addFields({ name: 'Result', value: `\`8${'='.repeat(n)}D\`` })
    .setFooter({ text: `${config.serverName} • Measured for ${target.username ?? 'member'}` });
  const t = tier(n);
  if (t) e.addFields({ name: 'Rarity', value: t, inline: true });
  return e;
}

async function handleCommand(i, rand = Math.random) {
  const target = i.options.getUser('username');
  const n = roll(rand);
  return i.reply({
    content: `${target}`, // the embed itself cannot ping, so ping the measured user here
    embeds: [buildEmbed(i.user, target, n)],
    allowedMentions: { users: [target.id] },
  });
}

module.exports = { commands, handleCommand, roll, WEIGHTS, TOTAL };
