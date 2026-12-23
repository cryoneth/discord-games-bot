# Discord Games Bot

Privacy-focused party games that run entirely inside Discord, built to be safe for company servers.

| Game | How it's played | Where |
|---|---|---|
| 🧠 **Trivia** | `/trivia start`: multiple-choice questions in 13 categories, answered with buttons, speed bonus, scoreboard | Chat |
| ⚔️ **Battle royale** | `/royale start`: players join with a button, the bot narrates rounds until one is left | Chat |
| 🎯 **Last One Standing** | `/laststanding start`: up to 250 players. Each round everyone secretly calls a coin flip, card colour, die, number or trap door. Wrong calls and no-shows are out until one player is left | Chat |
| 🐑 **Minority Wins** | `/minority start`: up to 250 players vote on a question with no right answer, and only the least popular answer survives. Ties keep everyone in, and the final two share the win | Chat |
| 🔤 **Word guess** | `/wordguess start`: the channel shares a set of guesses to find a secret five-letter word, entered through a pop-up and checked against a dictionary | Chat |
| 🕵️ **Who am I?** | `/whoami start`: the bot thinks of a famous person or fictional character and drops a hint every few seconds (what they do, when, where, facts, an emoji clue, then the shape of their name). Guess through a pop-up; fewer hints means more points, and typos are forgiven. Seven categories, including Crypto Twitter (founders, OGs and KOLs) | Chat |
| 🔎 **Guess the Logo** | `/logo start`: a tiny detail of a logo that zooms out step by step, then shows its colour, category and the shape of the name. 172 logos: cars, apps, social media, crypto, gaming, food, fashion, media and more | Chat |
| 🧩 **Emoji Quiz** | `/emojiquiz start`: work out the film, show, song, game, book, brand or saying from a row of emoji, with hints every few seconds | Chat |
| 🔀 **Word Scramble** | `/scramble start`: put the letters back in order before anyone else. Letters are filled in as time runs out | Chat |
| 📸 **More or Less** | `/followers start`: does the next celebrity have more or fewer Instagram followers? Right answers in a row score a bonus. Rounded counts from late 2026, kept in `src/games/data/followers.ts` | Chat |
| 🧐 **Fact or Fake** | `/factorfake start`: spot which surprising statements are true, then see why | Chat |
| 🎯 **Closest Wins** | `/closest start`: every answer is a number. Type an estimate; the three nearest score, with a bonus for hitting it exactly | Chat |
| 🥔 **Hot Potato** | `/hotpotato start`: 2–25 players throw a potato with a hidden fuse around at random. Hold on longer for more points, but don't be holding it when it blows | Chat |
| ❌ **Tic-tac-toe** | `/tictactoe @user`: challenge someone and play on a button grid | Chat |
| 🔴 **Four in a row** | `/fourinarow @user`: drop discs into a 7×6 board until someone connects four | Chat |
| ✂️ **Rock paper scissors** | `/rps @user` for best of 3 with hidden picks, or `/rps` for one round against the bot | Chat |
| 🔳 **Dots and boxes** | `/dotsandboxes @user`: draw lines on a 3×3 grid of boxes (pick a box, then a side). Close a box to score it and go again | Chat |
| 🪵 **Matchsticks** | `/matchsticks @user`: take 1, 2 or 3 sticks from a pile of 15–23. Whoever takes the last stick loses | Chat |
| ⚫ **Five in a row** | `/fiveinarow @user`: place stones on a 9×9 board (pick a row letter, then a column) until someone gets five in a row | Chat |
| 🫘 **Mancala** | `/mancala @user`: sow seeds around the board (Kalah rules). Last seed in your store gives a free turn, landing in an empty pit captures the pit opposite | Chat |
| 🃏 **Higher or lower** | `/higherlower @user`: take turns calling whether the next card is higher or lower. A same-rank card is safe, one wrong call loses | Chat |
| 🪢 **Hangman duel** | `/hangman @user`: each player hides a word for the other through a pop-up (or gets a random one), then you take turns guessing letters or the whole answer. Six misses and you hang | Chat |
| 🔢 **Number duel** | `/numberduel @user`: each player hides a number from 1 to 100, then you take turns guessing the other's with higher/lower hints. Equal turns, so the second player can still draw level | Chat |
| ⚡ **Reaction duel** | `/reaction @user`: wait for the button to turn green, then click first. Clicking early loses the round. First to 2 | Chat |
| 🤔 **Would you rather** | `/wouldyourather`: an anonymous two-option vote with a results bar | Chat |
| 🎨 **Sketch Party** | One player draws a secret word, everyone else guesses. The host sets the game length: a time limit (5–20 min), first to a score (300–1200), or 1–3 rounds, plus 45/60/80 s per drawing | Activity |
| 🕵️ **Odd One Out** | Everyone gets the same secret word except one player, who gets a similar one and doesn't know it. Players give clues in turn, discuss, then vote. A caught odd one can still steal points by guessing the real word. General and crypto/DeFi word decks | Activity |
| 🚫 **Forbidden Words** | Two teams. The describer explains a word without five banned words, by voice or typed clues. Teammates guess, and the other team sees the card and buzzes slips. Typed clues are checked automatically. General and crypto/DeFi decks | Activity |
| 🚦 **Mass Reaction** | Up to 100 players. The pad turns red, then green at a random moment. Tap too early, miss it, or be among the slowest (20/30/50%, host's choice) and you're out. Reaction time is measured on each player's screen, so lag doesn't count | Activity |
| 🗺️ **Land Grab** | Up to 100 players. Everyone keeps moving across a shared map: leave your land to draw a trail, come back to claim the whole loop (even other players' land). Run over someone's trail to knock them out; your own trail or a head-on crash on open ground knocks you out too, and you come back small. The host picks whether the killer takes the knocked-out player's land or it's cleared, and the speed (normal, fast, super fast). The map edge just stops you until you turn. Most land when the clock runs out (2/3/5 min) wins. Optional bots for small groups. **Crazy mode** adds random events: bombs drop on red target zones (often on the leader's land) and blow away land and anyone caught in them, gift boxes hand out a square of land, and ghosts make your trail uncuttable for 8 seconds | Activity |
| ⚡ **Quiz Arena** | Live multiple-choice quizzes with speed scoring and streaks. 27 built-in quizzes (gaming, food, music, movies and TV, sports, history, animals, brands, myths, the human body, words, internet culture, crypto basics, perps, DeFi, scam spotting, FTX, crashes and hacks, slang, memes, Bitcoin history, pop culture, general knowledge, science, geography, tech), plus an in-app editor (with JSON import/export) so members can write quizzes for their server | Activity |
| ♟️ **Chess** | Clocked 1v1 games (1+0 up to 15+10) between people in the call, with spectating. Plus **arena tournaments for up to 50 players** that moderators schedule ahead of time, Lichess style: sign up early or late, get paired automatically while it runs, win 2 / draw 1, two wins in a row doubles your points, berserk for +1. Tournament players can be in different voice channels | Activity |
| 📈 **Perp Arena** | Trading simulator with play money on a fictional token: long/short with leverage, liquidations, funding, fees, stop-loss/take-profit, a safe lending vault and a risky farm that can get exploited. Scripted market scenarios with news. Ends with a personal debrief of what went right or wrong | Activity |

**Activity games** run in one Discord Activity: `/play` (or `/draw`) opens it in a voice channel, the host picks a game, and everyone in the call plays. The host can end a game early and switch to another between games.

**Chess tournaments.** A moderator schedules one with `/tournament create name:"Friday Blitz" start:"2026-12-01 19:00" utc_offset:+1 time_control:3+2 duration:60`, or with **+ New tournament** on the Chess screen of the Activity (that form uses each moderator's local time). The bot announces it in the chosen channel. Members sign up with `/tournament join` or in the Activity, and see it under `/tournament list`. At the start time it begins on its own: everyone on the Chess screen in any voice channel of the server is paired automatically, over and over, until time runs out. Final standings are posted in the channel and counted for the chess leaderboard. Players who don't make their first move in 30 seconds, or leave mid-game for a minute, lose that game and are paused until they tap Resume. Tournaments are saved, so they survive a bot restart (games in progress at that moment are lost).

**Planned events and sign-ups.** Moderators can plan any game ahead of time: `/event create game:"Sketch Party" start:"2026-12-01 20:00" utc_offset:+1 voice_channel:#games`, or `game:"Anything"` for a general game night. The bot posts an announcement with **Register**, **Leave** and **Who's in** buttons and keeps the sign-up count on it up to date. Everyone signed up is reminded 15 minutes before and pinged when it starts, with how to join. Nobody else is ever pinged. Chess tournament announcements get the same buttons, so registering there joins the tournament. Members can also use `/event list`, `/event join` and `/event who`. Moderators can `/event edit`, `start-now` or `cancel` (signed-up members are told). Events are saved, so they survive restarts.

**Music (optional).** `/music play` a song name or a YouTube, SoundCloud, Bandcamp, Twitch or Vimeo link (plus Spotify and Apple Music links if turned on) in your voice channel, and `/music queue` or `nowplaying` to see what's on. Everyone can add songs; only moderators in the bot's voice channel can control playback, with `/music skip`, `pause`, `resume`, `stop`, `volume`, `loop` and `shuffle` or the ⏯ ⏭ ⏹ 🔁 buttons on the now-playing card. One queue per server. It leaves after a few minutes with nothing playing or nobody listening. It needs a Lavalink audio server next to the bot, which is off by default; see [Music](#music-optional) to turn it on.

Also: `/menu` (an interactive guide: pick any game from a dropdown to see how it works, how many can play and how to start it), `/help` (every game and the house rules on one page), `/leaderboard`, `/privacy`, and `/server-data` for server managers.

> 🎈 **All games and leaderboards are just for fun.** The bot says this on `/help`, `/leaderboard`, `/privacy`, the Activity's game picker and every Activity results post.

## Leaderboards

`/leaderboard period:<Today | This week | This month | All time> game:<optional>` shows the top 10 positions, plus your own position if you're further down. Boards show places, wins and games played, never point totals; points are only used behind the scenes to order the board. Days are UTC and weeks start on Monday. Each board shows when it resets.

These rules keep the boards fair:

- **2+ players to count.** Solo games (a solo quiz, solo Perp Arena, solving a word puzzle alone) are practice and score nothing. Players listed twice are counted once.
- **No win-trading in duels.** The same two players score at most 5 games of the same duel per day. After that they can keep playing, but nothing is recorded.
- **Quiz authors don't count on their own quizzes.** They know the answers, so they play along without a leaderboard entry.
- **Trivia counts everyone who answered**, not just people who scored.
- **Mass Reaction can't be faked by much.** Reaction time is measured on the player's screen so lag doesn't count, but it can never be slower than the server saw, and it can claim at most 300 ms of lag. A tap faster than 100 ms counts as a false start.

## Running it on a public server

### Who can do what

| Action | Who |
|---|---|
| Start and play any game, `/menu`, `/help`, `/leaderboard`, `/privacy` | Everyone |
| `/music play`, `/music queue`, `/music nowplaying` | Everyone |
| Skip, pause, stop, volume, loop and shuffle the music (commands or buttons) | Moderators in the bot's voice channel |
| Stop a running chat game | The person who started it, or a moderator |
| End an Activity game early, switch games | The Activity host (the first person who joined), or a moderator |
| `/mod games` (see every running game), `/mod stop` (stop everything in a channel, including a voice channel Activity), `/mod stop-all` | Moderators |
| **Skip a round** nobody is playing: `/mod skip`, or **Skip** inside an Activity (the host can too). Works for drawings, questions, votes, puzzles, lobbies and pauses | Moderators |
| **Take a player out** of the running games: `/mod remove player:@someone`, or ✕ next to their name in an Activity. They can't rejoin that session until it ends or `/mod let-back` | Moderators |
| **Take control** of an Activity (become its host) or **Stop game** from inside it | Moderators |
| `/server-data quizzes`: see every custom quiz and its author | **Manage Server** only (hidden from everyone else) |
| Write and edit your own quizzes in Quiz Arena | Everyone |
| Play chess, join or leave a tournament (`/tournament join`, or in the Activity) | Everyone |
| **Create, edit, start early, kick players from and remove chess tournaments** (`/tournament create/edit/start-now/kick/remove`, or the buttons in the Activity) | Moderators |
| Sign up for planned events and tournaments ahead of time (**Register** button, `/event join`) | Everyone |
| **Plan, edit, start early and cancel events** for any game (`/event create/edit/start-now/cancel`) | Moderators |
| **Abort or decide any chess game** (abort, white wins, black wins, draw) from inside the Activity | Moderators |
| `/server-data delete-quiz`: delete a custom quiz (members can't delete quizzes, not even their own) | **Manage Server** only |
| `/server-data wipe`: delete all of the server's scores and quizzes | **Manage Server** only, with a confirm button |
| Delete or stop recording **your own** scores (`/privacy forget-me`, `/privacy opt-out`) | Each member, for themselves only. Kept because privacy laws such as GDPR give people the right to erase their own data |

**Moderators** are members with **Manage Server**, plus anyone with a role listed in `MOD_ROLE_IDS` in `.env` (comma-separated role IDs; right-click a role → Copy Role ID). Moderator controls in an Activity need `VERIFY_ACTIVITY_INSTANCE=true` (the default), because that is how the bot learns which server an Activity is in.

Nobody can delete or change another member's scores, and members can't wipe the server's data. The bot never pings anyone, can't read messages, and every game is limited to one per channel (one duel per person) with a 2-second cooldown between commands.

### Option A: members never type a command

If your server blocks slash commands for members, they can still play most games:

- **Buttons don't need command permission.** A moderator starts `/trivia start`, `/royale start`, `/laststanding start`, `/minority start`, `/wordguess start`, `/whoami start`, `/logo start`, `/emojiquiz start`, `/scramble start`, `/followers start`, `/factorfake start`, `/closest start`, `/hotpotato start` or `/wouldyourather`, and everyone joins and plays with buttons.
- **Activity games don't need commands either.** Members open them from the 🚀 **Activities** button in a voice channel. They only need the **Use Activities** permission there.
- **The bot invites people in.** When the Activity opens, the bot posts an invite with a **Join** button in the text channel where `/play` was typed (or the server's system channel when it was started from the 🚀 Activities menu), so the whole server sees it. It updates as players join and the host picks a game, and says when the games have ended. It never posts in the voice channel's own chat, because that makes Discord desktop shrink the Activity for everyone playing. It needs **Send Messages** and **Embed Links** in that text channel.
- **Duels and `/leaderboard` need commands**, so they're mod-only in this setup.

### Option B: allow this bot's commands, and only this bot's

Discord's **Use Application Commands** permission covers every app at once. To open up only this bot, enable that permission in one channel, then switch every other app off there:

1. **Create a channel** such as `#games`. In its permissions, for `@everyone`:
   - Allow **Use Application Commands**.
   - Deny **Use External Apps**, so commands from apps members installed on their own accounts don't post publicly.
   - Keep it denied everywhere else, as you have now.
2. **Switch off every other app in that channel.** Go to **Server Settings → Integrations**. For **every other bot or app**, open it, then under **Channels** add `#games` and switch it **off** (✗).
3. **Optionally, keep this bot to that channel.** In **Server Settings → Integrations → this bot**, under **Channels**, turn off "All channels" and allow only `#games`.
4. **Leave `/server-data` alone.** It already requires **Manage Server**, so it stays hidden from members. Don't add a role override that allows it.
5. **Give `@everyone` Use Activities** in the voice channel(s) where you want Activity games.
6. **Test with an ordinary member account, not an admin.** Admins see every command. In `#games`, type `/` and check that only this bot's commands appear. Then try a command in another channel and check it's blocked.
7. **Repeat step 2 whenever you add a new bot.** New apps are allowed everywhere commands are allowed until you switch them off.

**What the Channels setting in Integrations means.** Each app's page has an **All Channels** switch, and you can add individual channels below it as exceptions.

| All Channels | `#games` added as | The app's commands work… |
|---|---|---|
| ✅ On | (not added) | everywhere |
| ✅ On | ❌ | everywhere **except** `#games` |
| ❌ Off | ✅ | **only** in `#games` |
| ❌ Off | (not added) | nowhere |

This only controls the app's slash commands. It doesn't stop the bot posting messages, and game buttons keep working. It also can't grant more than the channel allows: members still need **Use Application Commands** in that channel. Administrators can use every command everywhere, which is why step 6 says to test with a normal account.

Discord documents these settings only in outline. If an app still shows up in `#games` after step 2, remove that app's access with a `#games` channel override in its Integrations page, and re-test as a member.

### What can't be fully prevented

- **Alt accounts.** Someone with several accounts can still farm a little (for example, a royale with an alt). The 2-player rule and the duel pair limit keep this small. The boards are just for fun, and `/server-data wipe` resets them if needed.
- **Auto-clickers in Mass Reaction.** A script that clicks the moment the pad turns green looks like a very fast human. Taps under 100 ms are already rejected.
- **What people type.** Clues, quiz questions and Activity chat are typed by members, and only quizzes are saved. Mods can remove quizzes with `/server-data delete-quiz`, and remove people from the voice channel to end an Activity session.

## Privacy & security at a glance

- **Cannot read your chat.** Only the `Guilds` gateway intent is used. There is no Message Content access, and the bot can't see members or presence either.
- **Minimal data.** The only things stored are per-server score totals keyed by user ID (also split by day for the daily, weekly and monthly boards), quizzes members write for their server (with the author's user ID), chess tournaments with each entrant's user ID and tournament points, and who signed up for planned events (deleted two days after the event). Drawings, guesses, clues, votes, trades and in-game chat are kept in memory only. Old data is deleted automatically after 90 days by default.
- **User controls.** `/privacy my-data` exports a user's data, `/privacy forget-me` deletes it and `/privacy opt-out` stops tracking. Admins can delete all of a server's data with `/server-data wipe`.
- **No pings.** Every message the bot posts has mentions disabled, so it can never ping `@everyone`, roles or users.
- **Activity sandbox.** The Activity games run inside Discord's sandboxed iframe, and every request goes through Discord's proxy, so the server never sees players' IP addresses. It uses the `identify` OAuth scope only. Players are checked with Discord to confirm they're really in that Activity instance.
- **No third parties.** No analytics, trackers, CDNs or outside APIs other than Discord itself. Board images and animations are drawn on the server in memory with bundled fonts, contain no usernames and are never saved.
- **Hardened deploy.** The container runs as a non-root user with a read-only filesystem and all Linux capabilities dropped. HTTPS is handled by Caddy, and no access logs are written.

See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

## 1. Create the Discord application

1. Go to <https://discord.com/developers/applications> → **New Application**.
2. **General Information:** copy the **Application ID** into `DISCORD_CLIENT_ID`.
3. **Bot:** click **Reset Token** and copy it into `DISCORD_TOKEN`. Leave all **Privileged Gateway Intents OFF**.
4. **OAuth2:** copy the **Client Secret** into `DISCORD_CLIENT_SECRET`. Add the redirect `https://127.0.0.1` (Discord requires a placeholder for Activities).
5. **Activities → Settings:** enable Activities.
6. **Activities → URL Mappings:** map `/` to your domain, for example `games.example.com` (no `https://`).
7. **Installation:** use the scopes `bot` and `applications.commands` with the bot permissions **View Channels**, **Send Messages**, **Send Messages in Threads**, **Embed Links** and **Attach Files** (board images and animations are sent as attachments). Invite the bot with that link. If the bot is missing one of these in a channel, chat games reply with exactly which permission to grant instead of failing halfway.

## 2. Run locally

```bash
cp .env.example .env     # fill in the values
npm install
npm run build
npm run register         # registers slash commands (set DEV_GUILD_ID for instant updates)
npm run dev
```

Chat games work immediately. To test the Activity inside Discord, expose port 3000 over HTTPS, for example with `cloudflared tunnel --url http://localhost:3000`, and put that hostname in the URL mapping.

**Activity playground (no Discord needed).** Run `npm run play:server` and `npm run play:web` (two terminals, from the project folder), then open `http://localhost:5173/?name=Alice` in one tab and `?name=Bob` in others (without a name you get a random one). Each tab is a player with a fake sign-in. The mock mode only exists in the Vite dev server and is compiled out of production builds.

## 3. Deploy (Hetzner or any Docker host)

Point a DNS `A` record for your domain at the server, then:

```bash
git clone git@github.com:<you>/discord-games-bot.git && cd discord-games-bot
cp .env.example .env && nano .env      # set the Discord values and DOMAIN
docker compose up -d --build
docker compose run --rm bot node dist/register.js
```

If the server already runs a reverse proxy on ports 80/443, start only the bot with `docker compose up -d --build bot` and proxy your domain to `127.0.0.1:3000`. WebSocket upgrades must be allowed on `/ws`.

**Update:** `git pull && docker compose up -d --build`
**Logs:** `docker compose logs -f bot`

## Music (optional)

`/music` plays audio through [Lavalink](https://lavalink.dev) v4, a separate Java audio server that runs as a second container (`lavalink` in `docker-compose.yml`). It uses the [youtube-plugin](https://github.com/lavalink-devs/youtube-source) for YouTube, and [LavaSrc](https://github.com/topi314/LavaSrc) to turn Spotify and Apple Music links into YouTube plays (both off unless set up). Lavalink's port 2333 is only reachable on the Docker network, never from the internet. Its config is [`deploy/lavalink/application.yml`](deploy/lavalink/application.yml).

**It can't take the games down.** With music off, the bot doesn't connect to anything or ask for the voice intent, and `/music` replies that music isn't set up. When Lavalink is down, restarting or blocked by YouTube, `/music` says music is offline (or that a song couldn't be loaded) and keeps retrying in the background; the games carry on.

**Turn it on.** Add to the server's `.env` (next to the Discord values):

```bash
# Starts the lavalink container together with the bot
COMPOSE_PROFILES=music
# Any long random string (e.g. from `openssl rand -hex 24`); the bot and Lavalink both read it
LAVALINK_PASSWORD=
# Optional: leave voice after this many minutes idle or alone (1-60, default 3)
MUSIC_IDLE_MINUTES=3
```

Then `docker compose up -d --build` and re-register the commands once so `/music` appears: `docker compose run --rm bot node dist/register.js` (global commands can take a few minutes to show up everywhere). Check it with `docker compose logs -f lavalink bot`: Lavalink downloads its plugins on first start (about 30 s), then the bot logs `Music: Lavalink node main connected`. `LAVALINK_HOST`/`LAVALINK_PORT` are already set to the container in `docker-compose.yml`; when running locally with `npm run dev`, set `LAVALINK_HOST=localhost` and run Lavalink yourself.

**Discord permissions.** In the voice channels where people listen, the bot needs **View Channel**, **Connect** and **Speak** (and **Send Messages** + **Embed Links** in the text channel for the now-playing card). If one is missing, `/music play` names it. Add **Connect** and **Speak** to the invite link's permissions if you're inviting the bot fresh. Music also uses the **Guild Voice States** intent; it isn't privileged, so nothing to switch on in the developer portal.

**Memory.** Lavalink is Java: plan on about **300–600 MB** of RAM. Its heap is capped at 400 MB (`_JAVA_OPTIONS` in `docker-compose.yml`), with a 700 MB container limit. Check `free -m` on the server first if other bots share it.

**Signature decoding.** A third small container, `yt-cipher` (also in the `music` profile, its Node.js build, about 100 MB), decodes YouTube's player signatures for Lavalink, because the plugin's built-in decoder often falls behind YouTube's changes (logs say "Must find sig function"). It uses `LAVALINK_PASSWORD` as its password, so it needs no setup. Update it with `docker compose pull yt-cipher && docker compose up -d yt-cipher`.

**YouTube on a VPS (Hetzner included).** YouTube often blocks data-center IPs: songs fail with "Sign in to confirm you're not a bot" or similar, and the bot says YouTube may be blocking the server. Things to try, in order:

1. Update the youtube-plugin version in `deploy/lavalink/application.yml` to the [latest release](https://github.com/lavalink-devs/youtube-source/releases) and pull the newest Lavalink (`docker compose pull lavalink yt-cipher && docker compose up -d`). YouTube changes things often, so this is routine maintenance, not a one-off.
2. **OAuth** with a **burner** Google account (never your main one: it can be banned). Set `YOUTUBE_OAUTH=true` in `.env`, restart Lavalink, open `docker compose logs -f lavalink` and follow the device-code link it prints. Once signed in it logs a refresh token: put it in `YOUTUBE_REFRESH_TOKEN=` and set `YOUTUBE_SKIP_OAUTH_INIT=true`, so restarts don't ask again.
3. Or a **poToken**: generate `YOUTUBE_PO_TOKEN` and `YOUTUBE_VISITOR_DATA` with [youtube-trusted-session-generator](https://github.com/iv-org/youtube-trusted-session-generator). Not needed with OAuth.

SoundCloud, Bandcamp, Twitch and Vimeo don't have this problem, so links from those keep working either way.

**Spotify / Apple Music links (optional).** Set `LAVASRC_SPOTIFY=true` with `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` from <https://developer.spotify.com/dashboard>, and/or `LAVASRC_APPLEMUSIC=true` (with `APPLE_MUSIC_TOKEN` if it can't fetch one itself). The bot reads the same flags, so links for a source that's off are refused with a hint to type the song name. Each song is then looked up and played from YouTube.

**Keep voice up to date.** Discord is rolling out end-to-end encrypted voice (DAVE). Lavalink handles the voice connection, so keep the `lavalink:4` image pulled (`docker compose pull lavalink`) and `lavalink-client` updated in `package.json`.

**Privacy.** The bot stores nothing for music: the queue lives in memory and keeps only the requester's user ID. Search text goes from Lavalink to YouTube (or the other source), from the server's IP, never from members' devices. Only links to the sites listed above are accepted, so nobody can make the server fetch an arbitrary URL.

## Backups

All data (scores, daily boards, custom quizzes) is one SQLite file, `games.db`, in the `bot-data` Docker volume. Updating with `docker compose up -d --build` keeps it. **`docker compose down -v` deletes it.**

**Nightly backup without downtime.** `deploy/backup.sh` snapshots the database while the bot runs, checks the copy, and saves it as `~/backups/games-<date>.db.gz`, keeping 14 days (`KEEP_DAYS`, `BACKUP_DIR` to change). Install it on the server with `crontab -e`:

```
30 3 * * * PATH=/usr/local/bin:/usr/bin:/bin sh /root/discord-games-bot/deploy/backup.sh >> /root/backups/backup.log 2>&1
```

**Restore** a backup (this replaces the current data):

```bash
cd ~/discord-games-bot && docker compose stop bot
gunzip -c ~/backups/games-2026-11-18-0330.db.gz > /tmp/games.db
docker run --rm -v discord-games-bot_bot-data:/data -v /tmp:/b alpine sh -c 'rm -f /data/games.db* && cp /b/games.db /data/games.db && chown 1000:1000 /data/games.db'
docker compose start bot
```

Backups sit on the same machine, so also copy them somewhere else now and then (for example `scp` to your computer).

## Development

```
src/
  index.ts            bot entrypoint (Discord client + web server)
  register.ts         slash command registration
  store.ts            SQLite score store (node:sqlite)
  render/             board images and confetti GIFs (@napi-rs/canvas + gifenc)
  ui/card.ts          Components V2 message cards shared by every game
  games/              all chat games, duel/turn helpers, pure rules (logic.ts), session lock, content
  commands/           /play, /draw, /menu, /help, /leaderboard, /privacy, /server-data, /mod, /tournament, /event, /music
  music/              /music: Lavalink client (service.ts) and pure queue/query/idle rules (logic.ts)
  activity/server.ts  HTTP + WebSocket server for the Activity (auth, rate limits)
  activity/hub.ts     one per Activity instance: players, host, game picker, message envelope
  activity/base.ts    shared room plumbing for Activity games (seats, host, chat, timers)
  activity/room.ts    Sketch Party logic
  activity/games/     Odd One Out, Forbidden Words, Quiz Arena, Perp Arena (+ pure market engine), Mass Reaction, Land Grab (+ pure engine), Chess
  activity/chess/     chess clocks and rules (chess.js), arena scoring and pairing, the tournament service
  events/             planned events and sign-ups, and the sign-up board (announcements, reminders, pings) shared with chess tournaments
  activity/data/      word pairs, cards and built-in quizzes
  shared/             message types shared with the Activity frontend, one file per game
activity/             Activity frontend (Vite, vanilla TypeScript): hub in main.ts, one screen per game
scripts/              image preview, Activity playground
test/                 node:test suites
```

`npm run typecheck` · `npm test` · `npm run build` · `npx tsx scripts/preview-images.ts <dir>` renders every game image for a visual check
