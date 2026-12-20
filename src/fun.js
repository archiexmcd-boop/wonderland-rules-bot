const { SlashCommandBuilder } = require('discord.js');

const commands = [
  new SlashCommandBuilder().setName('pp').setDescription('Measure someone')
    .setDMPermission(false)
    .addUserOption((o) => o.setName('username').setDescription('Who to measure').setRequired(true)),
];

const roll = () => Math.floor(Math.random() * 20) + 1; // 1-20 inclusive

async function handleCommand(i, rand = roll) {
  const target = i.options.getUser('username');
  const n = rand();
  return i.reply({
    content: `${i.user}: ${target} dih is ${n} inch${n === 1 ? '' : 'es'}`,
    allowedMentions: { users: [target.id] }, // only the measured user is pinged
  });
}

module.exports = { commands, handleCommand, roll };
