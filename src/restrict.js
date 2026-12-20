const { PermissionsBitField } = require('discord.js');
const config = require('./config');

const deny = () => Object.fromEntries(config.restricted.map((p) => [p, false]));
const clear = () => Object.fromEntries(config.restricted.map((p) => [p, null]));

// Channels that support per-member overwrites and that the bot may edit.
function targetChannels(guild) {
  const me = guild.members.me;
  return guild.channels.cache.filter((c) =>
    c.permissionOverwrites && !c.isThread() &&
    !(typeof c.topic === 'string' && c.topic.startsWith('wonderland-ticket:')) && // ticket channels manage their own access
    c.permissionsFor(me)?.has(PermissionsBitField.Flags.ManageRoles) &&
    c.permissionsFor(me)?.has(PermissionsBitField.Flags.ViewChannel));
}

async function each(guild, fn) {
  let failed = 0;
  for (const ch of targetChannels(guild).values()) {
    try { await fn(ch); } catch (e) { failed++; console.warn(`[restrict] ${ch.name}: ${e.message}`); }
  }
  return failed;
}

// Deny chat for one user in every channel (member-level overwrite, no role).
const lock = (guild, userId) => each(guild, (ch) =>
  ch.permissionOverwrites.edit(userId, deny(), { reason: 'Wonderland: pending rules verification' }));

// Remove only the restricted bits; delete overwrite if it becomes empty.
const unlock = (guild, userId) => each(guild, async (ch) => {
  const ow = ch.permissionOverwrites.cache.get(userId);
  if (!ow) return;
  await ow.edit(clear(), 'Wonderland: rules verified');
  const fresh = ch.permissionOverwrites.cache.get(userId);
  if (fresh && fresh.allow.bitfield === 0n && fresh.deny.bitfield === 0n) await fresh.delete();
});

module.exports = { lock, unlock };
