require('dotenv').config();
const { PermissionsBitField } = require('discord.js');

const RULES = [
  'No doxxing or sharing personal information.',
  'Do not disrespect staff or other members.',
  'No botting, raiding, or destructive behavior.',
  'Do not violate Discord ToS or Community Guidelines.',
  'Do not excessively ping members, staff, or support teams.',
  'No NSFW media or content.',
  'Do not DM advertise your servers, services, products, or websites.',
  'Excessive pings towards staff will result in punishment.',
  'Excessive toxicity, harassment, or threats will result in punishment.',
  'Discriminatory language, hate speech, or slurs are not tolerated.',
  'Participating in the server with alts to evade punishment may result in a ban.',
  'Excessively NSFW discussions will result in punishment.',
  'Troll, joke, or fake tickets will result in punishment.',
  'Do not impersonate staff, businesses, or community members.',
  'No spreading false information or intentionally misleading members.',
  'Use channels for their intended purpose.',
  'Staff may punish behavior not explicitly listed if it negatively impacts the community.',
];

const name = process.env.SERVER_NAME || 'Wonderland';

const restricted = (process.env.RESTRICTED_PERMISSIONS ||
  'SendMessages,SendMessagesInThreads,CreatePublicThreads,CreatePrivateThreads,AddReactions')
  .split(',').map((s) => s.trim()).filter(Boolean);
for (const p of restricted) {
  if (!(p in PermissionsBitField.Flags)) throw new Error(`Unknown permission in RESTRICTED_PERMISSIONS: ${p}`);
}

const csv = (v, d) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : d);

const tickets = {
  // Defaults; /ticket-setup stores per-server values in the database, which take priority.
  categoryId: process.env.TICKET_CATEGORY_ID || null,
  logChannelId: process.env.TICKET_LOG_CHANNEL_ID || null,
  staffRoleIds: csv(process.env.TICKET_STAFF_ROLE_IDS, []),
  maxOpenPerUser: Math.max(1, parseInt(process.env.MAX_OPEN_TICKETS || '1', 10) || 1),
  categories: csv(process.env.TICKET_CATEGORIES, ['General Support', 'Report a Member', 'Appeal', 'Other']).slice(0, 5),
  closeDelaySeconds: 5,
  transcriptLimit: 5000,
};

module.exports = {
  tickets,
  token: process.env.DISCORD_TOKEN,
  guildId: process.env.GUILD_ID || null,
  rulesChannelId: process.env.RULES_CHANNEL_ID || null,
  dbPath: process.env.DB_PATH || './data/wonderland.db',
  serverName: name,
  color: parseInt((process.env.EMBED_COLOR || '#FFFFFF').replace('#', ''), 16),
  title: `${name}: Official Server Rules & Community Guidelines`,
  description:
    `Welcome to ${name}. This community is established as a safe, inclusive, and dedicated space for all members to collaborate, exchange ideas, and enjoy their experience together. Everyone deserves to feel secure, respected, and supported while participating here. Membership in this server requires strict adherence to the following standards.`,
  rules: RULES,
  buttonLabel: process.env.BUTTON_LABEL ||
    '✅ By clicking this button you agree that you will follow the rules stated above.',
  buttonId: 'wonderland:verify',
  restricted,
};
