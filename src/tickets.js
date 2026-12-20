const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const config = require('./config');
const tdb = require('./ticketdb');

const T = config.tickets;
const TOPIC_PREFIX = 'wonderland-ticket:';
const EPHEMERAL = MessageFlags.Ephemeral;
const pad = (n) => String(n).padStart(4, '0');
const isTicketChannel = (ch) => typeof ch?.topic === 'string' && ch.topic.startsWith(TOPIC_PREFIX);

/* ---------- configuration ---------- */

function effective(guildId) {
  const row = tdb.getConfig(guildId);
  const roles = row.staff_role_ids ? row.staff_role_ids.split(',').filter(Boolean) : T.staffRoleIds;
  return {
    row,
    categoryId: row.category_id || T.categoryId,
    logChannelId: row.log_channel_id || T.logChannelId,
    staffRoleIds: roles,
  };
}

function isStaff(member, cfg) {
  if (!member) return false;
  const p = member.permissions;
  if (p.has(PermissionFlagsBits.Administrator) || p.has(PermissionFlagsBits.ManageChannels)) return true;
  return cfg.staffRoleIds.some((r) => member.roles.cache.has(r));
}

/* ---------- commands ---------- */

const setupCommand = new SlashCommandBuilder()
  .setName('ticket-setup').setDescription('Configure the ticket system and post (or update) the ticket panel')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
  .addChannelOption((o) => o.setName('channel').setDescription('Channel for the ticket panel (default: here)')
    .addChannelTypes(ChannelType.GuildText))
  .addChannelOption((o) => o.setName('category').setDescription('Category where ticket channels are created')
    .addChannelTypes(ChannelType.GuildCategory))
  .addChannelOption((o) => o.setName('log-channel').setDescription('Channel that receives transcripts')
    .addChannelTypes(ChannelType.GuildText))
  .addRoleOption((o) => o.setName('staff-role').setDescription('Role that can see and manage tickets'))
  .addRoleOption((o) => o.setName('staff-role-2').setDescription('A second staff role'))
  .addRoleOption((o) => o.setName('staff-role-3').setDescription('A third staff role'));

const ticketCommand = new SlashCommandBuilder()
  .setName('ticket').setDescription('Manage the ticket you are in').setDMPermission(false)
  .addSubcommand((s) => s.setName('close').setDescription('Close this ticket')
    .addStringOption((o) => o.setName('reason').setDescription('Reason for closing').setMaxLength(500)))
  .addSubcommand((s) => s.setName('claim').setDescription('Claim this ticket (staff)'))
  .addSubcommand((s) => s.setName('add').setDescription('Add a member to this ticket (staff)')
    .addUserOption((o) => o.setName('member').setDescription('Member to add').setRequired(true)))
  .addSubcommand((s) => s.setName('remove').setDescription('Remove a member from this ticket (staff)')
    .addUserOption((o) => o.setName('member').setDescription('Member to remove').setRequired(true)));

const commands = [setupCommand, ticketCommand];

/* ---------- panel ---------- */

function panelMessage(guild) {
  const embed = new EmbedBuilder()
    .setColor(config.color)
    .setAuthor({ name: config.serverName, iconURL: guild.iconURL() || undefined })
    .setTitle(`${config.serverName}: Support Tickets`)
    .setDescription(
      'Need help from the staff team? Choose the category that best matches your request and a private channel will be opened for you.\n\n' +
      '**Before opening a ticket**\n' +
      '- Describe your issue clearly so staff can help quickly.\n' +
      '- Only one person at a time should be handled per ticket.\n' +
      '- Troll, joke, or fake tickets will result in punishment.')
    .setFooter({ text: `${config.serverName} • Support`, iconURL: guild.iconURL() || undefined });
  const row = new ActionRowBuilder().addComponents(T.categories.map((label, i) =>
    new ButtonBuilder().setCustomId(`ticket:open:${i}`).setLabel(label.slice(0, 80))
      .setStyle(i === 0 ? ButtonStyle.Primary : ButtonStyle.Secondary)));
  return { embeds: [embed], components: [row] };
}

async function handleSetup(i) {
  const cfg = effective(i.guildId);
  const next = { ...cfg.row };
  const cat = i.options.getChannel('category');
  const log = i.options.getChannel('log-channel');
  const roles = ['staff-role', 'staff-role-2', 'staff-role-3'].map((n) => i.options.getRole(n)).filter(Boolean);
  if (cat) next.category_id = cat.id;
  if (log) next.log_channel_id = log.id;
  if (roles.length) next.staff_role_ids = [...new Set(roles.map((r) => r.id))].join(',');
  const eff = {
    category: next.category_id || T.categoryId, log: next.log_channel_id || T.logChannelId,
    roles: next.staff_role_ids ? next.staff_role_ids.split(',') : T.staffRoleIds,
  };
  if (!eff.roles.length) {
    return i.editReply('Pick at least one staff role with `staff-role`, so someone can see tickets (administrators always can).');
  }
  const me = i.guild.members.me;
  const channel = i.options.getChannel('channel') ||
    (next.panel_channel_id && await i.guild.channels.fetch(next.panel_channel_id).catch(() => null)) || i.channel;
  if (!channel.permissionsFor(me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
    return i.editReply(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
  }
  if (!i.guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return i.editReply('I need the Manage Channels permission to create ticket channels.');
  }

  // never duplicate: edit the existing panel in place when it is still there and in the same channel
  let msg = null;
  if (next.panel_channel_id && next.panel_message_id) {
    const old = await i.guild.channels.fetch(next.panel_channel_id).catch(() => null);
    const oldMsg = old?.isTextBased() ? await old.messages.fetch(next.panel_message_id).catch(() => null) : null;
    if (oldMsg && old.id === channel.id) { msg = await oldMsg.edit(panelMessage(i.guild)); }
    else if (oldMsg) await oldMsg.delete().catch(() => {});
  }
  if (!msg) msg = await channel.send(panelMessage(i.guild));
  next.panel_channel_id = channel.id; next.panel_message_id = msg.id;
  tdb.saveConfig(i.guildId, next);

  return i.editReply([
    `Ticket panel is live in ${channel}: ${msg.url}`,
    `Category: ${eff.category ? `<#${eff.category}>` : 'none (channels are created at the top level)'}`,
    `Transcripts: ${eff.log ? `<#${eff.log}>` : 'not set (transcripts are only sent to the ticket opener)'}`,
    `Staff roles: ${eff.roles.map((r) => `<@&${r}>`).join(' ')}`,
  ].join('\n'));
}

/* ---------- opening ---------- */

function openModal(i, index) {
  const label = T.categories[index];
  if (!label) return i.reply({ content: 'That ticket category no longer exists.', flags: EPHEMERAL });
  const cfg = effective(i.guildId);
  if (!cfg.staffRoleIds.length) {
    return i.reply({ content: 'Tickets are not fully configured yet. Please contact an administrator.', flags: EPHEMERAL });
  }
  if (tdb.openCount(i.guildId, i.user.id) >= T.maxOpenPerUser) {
    return i.reply({ content: `You already have ${T.maxOpenPerUser === 1 ? 'an open ticket' : 'the maximum number of open tickets'}. Please use or close it first.`, flags: EPHEMERAL });
  }
  const modal = new ModalBuilder().setCustomId(`ticket:modal:${index}`).setTitle(label.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('subject').setLabel('Subject')
        .setStyle(TextInputStyle.Short).setMinLength(3).setMaxLength(100).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('details').setLabel('Describe your request')
        .setStyle(TextInputStyle.Paragraph).setMinLength(10).setMaxLength(1000).setRequired(true)));
  return i.showModal(modal);
}

const creating = new Set(); // users with a ticket creation in flight

async function createTicket(i, index) {
  await i.deferReply({ flags: EPHEMERAL });
  const label = T.categories[index];
  if (!label) return i.editReply('That ticket category no longer exists.');
  const cfg = effective(i.guildId);
  const subject = i.fields.getTextInputValue('subject').trim();
  const details = i.fields.getTextInputValue('details').trim();
  const key = `${i.guildId}:${i.user.id}`;
  if (creating.has(key) || tdb.openCount(i.guildId, i.user.id) >= T.maxOpenPerUser) {
    return i.editReply('You already have an open ticket.');
  }
  creating.add(key);
  let id = null;
  try {
    id = tdb.createTicket(i.guildId, i.user.id, label, subject);
    const me = i.guild.members.me;
    const allow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
    const overwrites = [
      { id: i.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: i.user.id, allow },
      { id: me.id, allow: [...allow, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
      ...cfg.staffRoleIds.filter((r) => i.guild.roles.cache.has(r)).map((r) => ({ id: r, allow })),
    ];
    const parent = cfg.categoryId && i.guild.channels.cache.get(cfg.categoryId)?.type === ChannelType.GuildCategory
      ? cfg.categoryId : undefined;
    const safe = i.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'member';
    const channel = await i.guild.channels.create({
      name: `ticket-${pad(id)}-${safe}`, type: ChannelType.GuildText, parent,
      topic: `${TOPIC_PREFIX}${id} | opener:${i.user.id} | ${label}`,
      permissionOverwrites: overwrites, reason: `Ticket #${pad(id)} opened by ${i.user.tag}`,
    });
    tdb.setChannel(id, channel.id);

    const embed = new EmbedBuilder().setColor(config.color)
      .setAuthor({ name: config.serverName, iconURL: i.guild.iconURL() || undefined })
      .setTitle(`Ticket #${pad(id)}: ${label}`)
      .setDescription('Thank you for contacting the Wonderland staff team. A staff member will be with you shortly.')
      .addFields({ name: 'Subject', value: subject }, { name: 'Details', value: details },
        { name: 'Opened by', value: `${i.user}`, inline: true }, { name: 'Status', value: 'Waiting for staff', inline: true })
      .setFooter({ text: `${config.serverName} • Ticket #${pad(id)}` }).setTimestamp();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:claim').setLabel('Claim').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('ticket:close').setLabel('Close').setStyle(ButtonStyle.Danger));
    const staffPing = cfg.staffRoleIds.map((r) => `<@&${r}>`).join(' ');
    await channel.send({
      content: `${i.user} ${staffPing}`.trim(), embeds: [embed], components: [row],
      allowedMentions: { users: [i.user.id], roles: cfg.staffRoleIds },
    });
    return i.editReply(`Your ticket is open: ${channel}`);
  } catch (e) {
    console.error('[ticket:create]', e);
    if (id !== null) {
      const t = tdb.byId(id);
      if (t?.channel_id) await i.guild.channels.delete(t.channel_id).catch(() => {});
      tdb.deleteTicket(id);
    }
    return i.editReply('I could not create your ticket. Please try again or contact staff. (Check that I have Manage Channels and Manage Roles.)');
  } finally { creating.delete(key); }
}

/* ---------- claim / close ---------- */

async function claim(i) {
  const ticket = tdb.byChannel(i.channelId);
  if (!ticket || ticket.status !== 'open') return i.reply({ content: 'This is not an open ticket.', flags: EPHEMERAL });
  if (!isStaff(i.member, effective(i.guildId))) return i.reply({ content: 'Only staff can claim tickets.', flags: EPHEMERAL });
  if (ticket.claimed_by && ticket.claimed_by !== i.user.id) {
    return i.reply({ content: `Already claimed by <@${ticket.claimed_by}>.`, flags: EPHEMERAL, allowedMentions: { parse: [] } });
  }
  if (ticket.claimed_by === i.user.id) return i.reply({ content: 'You already claimed this ticket.', flags: EPHEMERAL });
  if (!tdb.claim(ticket.id, i.user.id)) return i.reply({ content: 'This ticket is already closed.', flags: EPHEMERAL });
  if (i.isButton()) {
    // reflect the claim in the original embed
    const e = EmbedBuilder.from(i.message.embeds[0]);
    const fields = (e.data.fields || []).map((f) => f.name === 'Status' ? { ...f, value: `Claimed by ${i.user}` } : f);
    e.setFields(fields);
    await i.message.edit({ embeds: [e] }).catch(() => {});
  }
  return i.reply({ content: `${i.user} has claimed this ticket and will assist you.`, allowedMentions: { parse: [] } });
}

function closeModal(i) {
  const ticket = tdb.byChannel(i.channelId);
  if (!ticket || ticket.status !== 'open') return i.reply({ content: 'This is not an open ticket.', flags: EPHEMERAL });
  if (!canClose(i, ticket)) return i.reply({ content: 'Only staff or the ticket opener can close this ticket.', flags: EPHEMERAL });
  return i.showModal(new ModalBuilder().setCustomId('ticket:closemodal').setTitle(`Close ticket #${pad(ticket.id)}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason')
      .setLabel('Reason (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500))));
}

const canClose = (i, ticket) => ticket.user_id === i.user.id || isStaff(i.member, effective(i.guildId));

async function buildTranscript(channel, ticket) {
  const all = [];
  let before;
  while (all.length < T.transcriptLimit) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = [
    `${config.serverName} - Ticket #${pad(ticket.id)} (${ticket.category})`,
    `Subject: ${ticket.subject}`, `Opened: ${new Date(ticket.created_at).toISOString()}`, `Messages: ${all.length}`, '='.repeat(60),
  ];
  for (const m of all) {
    const parts = [];
    if (m.content) parts.push(m.content);
    for (const e of m.embeds) {
      parts.push(`[embed] ${[e.title, e.description, ...(e.fields || []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join(' | ')}`);
    }
    for (const a of m.attachments.values()) parts.push(`[attachment] ${a.url}`);
    lines.push(`[${new Date(m.createdTimestamp).toISOString()}] ${m.author.tag}: ${parts.join('\n    ') || '(no content)'}`);
  }
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function closeTicket(guild, channel, ticket, closedBy, reason) {
  // atomic: only the first caller proceeds, so double clicks / races cannot close twice
  if (!tdb.close(ticket.id, closedBy.id, reason)) return false;
  const cfg = effective(guild.id);
  let file = null;
  try {
    file = new AttachmentBuilder(await buildTranscript(channel, ticket), { name: `ticket-${pad(ticket.id)}.txt` });
  } catch (e) { console.error('[ticket:transcript]', e); }

  const summary = new EmbedBuilder().setColor(config.color)
    .setTitle(`Ticket #${pad(ticket.id)} closed`)
    .addFields(
      { name: 'Opened by', value: `<@${ticket.user_id}>`, inline: true },
      { name: 'Closed by', value: `${closedBy}`, inline: true },
      { name: 'Claimed by', value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Nobody', inline: true },
      { name: 'Category', value: ticket.category, inline: true },
      { name: 'Subject', value: ticket.subject.slice(0, 1024) },
      { name: 'Reason', value: reason || 'No reason given' })
    .setFooter({ text: config.serverName }).setTimestamp();
  const payload = { embeds: [summary], files: file ? [file] : [], allowedMentions: { parse: [] } };

  if (cfg.logChannelId) {
    const log = await guild.channels.fetch(cfg.logChannelId).catch(() => null);
    if (log?.isTextBased()) await log.send(payload).catch((e) => console.error('[ticket:log]', e.message));
  }
  const opener = await guild.client.users.fetch(ticket.user_id).catch(() => null);
  if (opener) await opener.send({ ...payload, files: file ? [new AttachmentBuilder(file.attachment, { name: file.name })] : [] }).catch(() => {});
  return true;
}

async function finishClose(i, reason) {
  const ticket = tdb.byChannel(i.channelId);
  if (!ticket || ticket.status !== 'open') return i.editReply('This ticket is already closed.');
  if (!canClose(i, ticket)) return i.editReply('Only staff or the ticket opener can close this ticket.');
  const ok = await closeTicket(i.guild, i.channel, ticket, i.user, reason);
  if (!ok) return i.editReply('This ticket is already closed.');
  await i.editReply('Closing ticket.');
  await i.channel.send({
    embeds: [new EmbedBuilder().setColor(config.color)
      .setDescription(`Ticket closed by ${i.user}. This channel will be deleted in ${T.closeDelaySeconds} seconds.`)],
    allowedMentions: { parse: [] },
  }).catch(() => {});
  setTimeout(() => i.channel.delete(`Ticket #${pad(ticket.id)} closed`)
    .catch((e) => console.error('[ticket:delete]', e.message)), T.closeDelaySeconds * 1000);
}

/* ---------- add / remove ---------- */

async function addRemove(i, add) {
  const ticket = tdb.byChannel(i.channelId);
  if (!ticket || ticket.status !== 'open') return i.editReply('Use this inside an open ticket.');
  if (!isStaff(i.member, effective(i.guildId))) return i.editReply('Only staff can do that.');
  const user = i.options.getUser('member');
  if (user.bot) return i.editReply('Bots cannot be added to tickets.');
  if (user.id === ticket.user_id) return i.editReply('The ticket opener always has access.');
  if (add) {
    await i.channel.permissionOverwrites.edit(user.id, {
      ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true,
    });
    await i.channel.send({ content: `${user} was added to the ticket by ${i.user}.`, allowedMentions: { users: [user.id] } });
    return i.editReply(`Added ${user}.`);
  }
  await i.channel.permissionOverwrites.delete(user.id);
  return i.editReply({ content: `Removed ${user}.`, allowedMentions: { parse: [] } });
}

/* ---------- entry points used by index.js ---------- */

async function handleCommand(i) {
  if (i.commandName === 'ticket-setup') {
    await i.deferReply({ flags: EPHEMERAL });
    return handleSetup(i);
  }
  const sub = i.options.getSubcommand();
  if (sub === 'claim') return claim(i);
  if (sub === 'close') {
    const ticket = tdb.byChannel(i.channelId);
    await i.deferReply({ flags: EPHEMERAL });
    if (!ticket) return i.editReply('Use this inside an open ticket.');
    return finishClose(i, i.options.getString('reason'));
  }
  await i.deferReply({ flags: EPHEMERAL });
  return addRemove(i, sub === 'add');
}

// returns true when the interaction belonged to the ticket system
async function handleComponent(i) {
  const id = i.customId;
  if (!id.startsWith('ticket:')) return false;
  if (!i.inGuild()) return true;
  if (i.isButton()) {
    if (id.startsWith('ticket:open:')) await openModal(i, Number(id.split(':')[2]));
    else if (id === 'ticket:claim') await claim(i);
    else if (id === 'ticket:close') await closeModal(i);
  } else if (i.isModalSubmit()) {
    if (id.startsWith('ticket:modal:')) await createTicket(i, Number(id.split(':')[2]));
    else if (id === 'ticket:closemodal') {
      await i.deferReply({ flags: EPHEMERAL });
      await finishClose(i, i.fields.getTextInputValue('reason').trim() || null);
    }
  }
  return true;
}

/* ---------- lifecycle ---------- */

// Bring the database back in line with Discord after a restart.
async function reconcile(guild) {
  for (const t of tdb.openTickets(guild.id)) {
    const ch = t.channel_id ? await guild.channels.fetch(t.channel_id).catch(() => null) : null;
    if (!ch) tdb.close(t.id, null, 'Channel no longer exists');
  }
  for (const t of tdb.closedWithChannel(guild.id)) { // closed but the bot restarted before deleting
    const ch = await guild.channels.fetch(t.channel_id).catch(() => null);
    if (ch) await ch.delete(`Ticket #${pad(t.id)} closed`).catch(() => {});
    tdb.clearChannel(t.id);
  }
}

// A staff member deleted the channel by hand.
function onChannelDelete(ch) {
  const t = ch.id && tdb.byChannel(ch.id);
  if (t?.status === 'open') tdb.close(t.id, null, 'Channel deleted manually');
}

module.exports = { commands, handleCommand, handleComponent, reconcile, onChannelDelete, isTicketChannel };
