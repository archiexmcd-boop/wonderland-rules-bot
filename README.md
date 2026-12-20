# Wonderland Verification Bot

Chat verification without roles. New members get per-member channel overwrites denying chat; clicking the button removes them and stores `verified` in SQLite.

**Setup**
1. Discord Developer Portal: create bot, enable **Server Members Intent**, invite with scopes `bot applications.commands` and permissions View Channels, Send Messages, Embed Links, **Manage Roles** (needed for channel overwrites; the bot's role must sit high enough) .
2. Set `DISCORD_TOKEN` (and `GUILD_ID`). See `.env.example` for the rest.
3. `npm install && npm start` (Node >= 22.13).
4. Run `/setup-rules` in your rules channel.

**Railway:** add a volume mounted at `/data` and set `DB_PATH=/data/wonderland.db`, otherwise verification data is lost on redeploy.

First boot records the install time; members who joined earlier are never restricted.
