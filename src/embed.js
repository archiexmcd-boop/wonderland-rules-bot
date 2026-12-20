const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');

function buildRulesMessage(guild) {
  const list = config.rules.map((r, i) => `**${i + 1}.** ${r}`).join('\n');
  const embed = new EmbedBuilder()
    .setColor(config.color)
    .setTitle(config.title)
    .setDescription(`${config.description}\n\n${list}`)
    .setFooter({ text: `${config.serverName} • Community Guidelines`, iconURL: guild?.iconURL() || undefined });
  if (guild?.iconURL()) embed.setAuthor({ name: config.serverName, iconURL: guild.iconURL() });
  else embed.setAuthor({ name: config.serverName });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(config.buttonId).setStyle(ButtonStyle.Success)
      .setLabel(config.buttonLabel.slice(0, 80)));
  return { embeds: [embed], components: [row] };
}
module.exports = { buildRulesMessage };
