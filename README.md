# Wonderland Verification Bot

Chat verification without roles. New members get per-member channel overwrites denying chat; clicking the button removes them and stores `verified` in SQLite.

**Setup**
1. Discord Developer Portal: create bot, enable **Server Members Intent**, invite with scopes `bot applications.commands` and permissions View Channels, Send Messages, Embed Links, **Manage Roles** (needed for channel overwrites; the bot's role must sit high enough) .
2. Set `DISCORD_TOKEN` (and `GUILD_ID`). See `.env.example` for the rest.
3. `npm install && npm start` (Node >= 22.13).
4. Run `/setup-rules` in your rules channel.

**Railway:** add a volume mounted at `/data` and set `DB_PATH=/data/wonderland.db`, otherwise verification data is lost on redeploy.

First boot records the install time; members who joined earlier are never restricted.

## Tickets

1. In the Developer Portal enable the **Message Content Intent** as well (needed for transcripts), and give the bot **Manage Channels**.
2. Run `/ticket-setup staff-role:@Staff category:#Tickets log-channel:#ticket-logs` in the channel where the panel should go. Re-running it edits the existing panel instead of posting a duplicate.
3. Members click a category button, fill in a subject and details, and get a private channel visible to them and the staff roles. Unverified members can open tickets too (useful for appeals).
4. In a ticket: **Claim** and **Close** buttons, or `/ticket claim`, `/ticket close [reason]`, `/ticket add @user`, `/ticket remove @user`. Closing posts a text transcript to the log channel, DMs it to the opener, then deletes the channel.

Ticket state lives in the same SQLite database, so open tickets survive restarts. Set `TICKET_TRANSCRIPT_CONTENT=false` to skip the Message Content intent.

## Welcome and boost messages

New members and server boosts get an embed in `WELCOME_CHANNEL_ID` (default `1583864620978937861`; boosts can use `BOOST_CHANNEL_ID`). Text is customizable through `WELCOME_MESSAGE`, `BOOST_MESSAGE` and the title variables; see `.env.example`. Set `WELCOME_ENABLED=false` to turn it off. Turn off Discord's own system messages and other greeter bots (Carl-bot) to avoid duplicates.

## Logging

Run `/log-setup set category:default channel:#logs` to send every log to one channel, or set `messages`, `members`, `moderation`, `server` and `voice` to separate channels. `/log-setup disable`, `reset` and `status` manage them.

Logged: deleted, edited and purged messages (purges include a text file), joins (with account age and a new-account warning), leaves and kicks, nickname and role changes, timeouts, bans and unbans, channel and role create, delete and permission changes, voice joins, leaves and moves, and verification events. Ticket channels are never logged here, and neither are the log channels themselves. Give the bot **View Audit Log** so entries show who did it. Message text needs the Message Content intent, and the bot can only show the text of messages it saw since it last started.

## Leveling

Members earn 15-25 XP per message (60 second cooldown) and level up on the MEE6 curve. Bots, ticket channels and unverified members earn nothing.

- `/rank [member]` and `/leaderboard [page]` are open to everyone.
- `/level-config` (administrators): `announce` (channel or off), `toggle`, `reward-add level role`, `reward-remove`, `rewards`, `set-xp`, `reset`.
- `/force-level member level` (administrators) sets a member to an exact level.
- Role rewards stack. The bot needs Manage Roles and a role above the reward roles.
- Env: `LEVELING_ENABLED`, `XP_MIN`, `XP_MAX`, `XP_COOLDOWN_SECONDS`.

## Info message

`/info channel:#info` (administrators) posts the Wonderland welcome embed in that channel. Running it again in the same channel edits the existing message. The rules channel link comes from `INFO_RULES_CHANNEL_ID`.

## Giveaways

`/giveaway-run type:<discord|steam|roblox> prize:<promo link or key>` (administrators) posts a giveaway with an Enter button in the current channel. It runs for 24 hours (live countdown), then picks a random winner and sends the prize to them by DM. If their DMs are closed, or nobody entered, the prize goes to the host. The prize is never shown in the channel and is wiped from the database when the giveaway ends. After a giveaway ends, the same type is on cooldown for 24 hours. Giveaways survive restarts.
