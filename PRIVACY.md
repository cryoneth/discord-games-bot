# Privacy Policy

This document describes the data handled by this bot as shipped in this repository. Whoever operates an instance of the bot is the data controller for that instance.

## Data we store

| Data | Why | Retention |
|---|---|---|
| Discord user ID, server ID, game, points, wins, games played, last-updated time | Leaderboards | Deleted automatically after 90 days without updates (configurable) |
| The same points, wins and games played split by UTC day | Daily, weekly and monthly leaderboards | Days older than 90 days are deleted automatically (configurable) |
| Discord user ID of users who opted out | To honor the opt-out | Until the user opts back in |
| Quizzes written in Quiz Arena: title, questions, answers, the author's Discord user ID, the server ID, created/edited/last-played times | So the server's members can play them again, and so only the author can edit them (server managers can delete them) | Deleted automatically after 90 days without being edited or played (configurable) |
| Chess tournaments: name, time control, start time, length, player limit, announcement channel ID, the organising moderator's user ID. For each player who joins: user ID, tournament points, wins, draws, losses, games, win streak, points per game, colour balance, whether a moderator removed them | To run tournaments scheduled ahead of time, keep standings across restarts and show results | Deleted automatically 90 days after the tournament ends (configurable), or when a moderator removes it |
| Planned events: game, title, details, start time, player limit, announcement and voice channel IDs, the organising moderator's user ID, and the announcement message ID. For each member who signs up: user ID and sign-up time | So members can sign up ahead of time and be pinged when the event starts | Deleted automatically two days after the event starts or is cancelled |

That is all. No usernames, nicknames, avatars, emails, IP addresses, message content, drawings or guesses are stored.

## Audit log (only if the operator turns it on)

Operators can enable an audit log for security, abuse handling and support. When it is on, each action taken with the bot is recorded with its time, server ID, channel ID and user ID: slash commands with their options and outcome, button and menu clicks, opening or leaving the Activity, game results, chess pairings and results, tournament changes, and the bot joining or leaving a server. If the operator chooses, usernames and server names are recorded as well. It never contains message content, typed form answers, drawings, chat, tokens or IP addresses, and results of players who opted out are left out.

The log is kept on the bot's server for 30 days by default (configurable) and may be sent to a log service the operator chooses. Because it serves security and abuse handling, `/privacy forget-me` does not remove past entries. They expire on their own when the retention period ends.

## Data we process temporarily (memory only)

- **Activity games:** display names, drawings, guesses, clues, votes, simulated trades, chess moves and in-game chat. These are discarded when the game ends or everyone leaves. Perp Arena uses play money and a fictional asset; no real funds or market data are involved.
- **Chess tournament names:** to show standings of players who aren't online, their display name is looked up from Discord with the bot's token and kept in memory only.
- **OAuth access token:** sent by the Activity once so the server can confirm who the player is with Discord. It is never stored or logged.
- **Chat games:** button clicks, word guesses and would-you-rather votes during a game. Votes are anonymous and discarded when voting closes.
- **Game images:** boards and animations are drawn in memory and uploaded to Discord as message attachments. They contain only the game state (no usernames) and are never saved on the server.

## Data we never access

- **Server messages.** The bot has no Message Content intent.
- **Member lists and presence.** The bot has no privileged intents.
- **Players' IP addresses in the Activity.** Discord proxies all traffic, and the server writes no access logs.

## Your rights

- `/privacy info` explains what is stored.
- `/privacy my-data` gives you a JSON export of everything stored about you.
- `/privacy forget-me` deletes all of your records immediately, including quizzes you wrote, your chess tournament entries and your event sign-ups (tournaments and events you organised stay, without your user ID).
- `/privacy opt-out` deletes your records and stops new ones from being recorded.
- Server managers can use `/server-data wipe` to delete all records for their server, including its quizzes, chess tournaments and events, and `/server-data delete-quiz` to remove a single quiz.

## Just for fun

All games and leaderboards are just for fun.

## Third parties

None by default. The only external service contacted is Discord's API, plus the audit log service if the operator configures one.
