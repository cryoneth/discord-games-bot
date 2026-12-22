import {
  ApplicationCommandOptionType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type CommandInteractionOption,
  type Interaction,
} from 'discord.js';
import { ChessService, type TourneyEvent } from './activity/chess/service.js';
import { startWebServer } from './activity/server.js';
import { cleanText } from './activity/room.js';
import { chessSignupSource, handleTournament, handleTournamentAutocomplete, tournamentAnnouncer } from './commands/tournament.js';
import { eventAnnouncer, eventSignupSource, handleEvent, handleEventAutocomplete } from './commands/event.js';
import { discordPoster, SignupBoard } from './events/board.js';
import { EventService } from './events/service.js';
import { handleAutocomplete, handleHelp, handleLaunch, handleLeaderboard, handlePrivacy, handleServerData } from './commands/meta.js';
import { handleMenu } from './commands/menu.js';
import { handleMod } from './commands/mod.js';
import { handleMusic, handleMusicButton, isMusicButton } from './commands/music.js';
import { loadConfig } from './config.js';
import { handleDots, handleFourInARow, handleGomoku, handleHigherLower, handleMancala, handleNim, handleTicTacToe } from './games/boardgames.js';
import { handleClosest } from './games/closest.js';
import { handleFactorfake } from './games/factorfake.js';
import { handleFollowers } from './games/followers.js';
import { handleHotpotato } from './games/hotpotato.js';
import { handleLogo } from './games/logo.js';
import { handleReaction } from './games/reaction.js';
import { handleHangman, handleNumberDuel } from './games/secretduels.js';
import { handleLastStanding } from './games/laststanding.js';
import { handleMinority } from './games/minority.js';
import { handleRoyale } from './games/royale.js';
import { handleRps } from './games/rps.js';
import { ChannelSessions } from './games/sessions.js';
import { handleTrivia } from './games/trivia.js';
import { handleWhoami } from './games/whoami.js';
import { handleWordguess } from './games/wordguess.js';
import { handleEmojiquiz, handleScramble } from './games/wordplay.js';
import { handleWouldYouRather } from './games/wyr.js';
import { setModRoles } from './moderation.js';
import { ScoreStore } from './store.js';
import { audit, AuditLog, auditConfigFromEnv, auditLog, setAuditLog, type AuditFields } from './util/audit.js';
import { log } from './util/log.js';
import { MusicService } from './music/service.js';
import { Cooldown } from './util/ratelimit.js';

const config = loadConfig();
setAuditLog(new AuditLog(auditConfigFromEnv(config.dataDir)));
audit('bot.start', { pid: process.pid, node: process.version });
setModRoles(config.modRoleIds);
const store = new ScoreStore(config.dataDir);
const sessions = new ChannelSessions();
const commandCooldown = new Cooldown(2000);

// Least privilege: only the Guilds intent. No message content, members or presence.
// Voice states only when music is on: the bot has to see who is in its voice channel.
const client = new Client({
  intents: config.music ? [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] : [GatewayIntentBits.Guilds],
  // Nothing the bot posts can ever ping anyone (e.g. @everyone injected via a name).
  allowedMentions: { parse: [], repliedUser: false },
});

async function route(interaction: ChatInputCommandInteraction): Promise<void> {
  switch (interaction.commandName) {
    case 'trivia':
      return handleTrivia(interaction, { store, sessions });
    case 'royale':
      return handleRoyale(interaction, { store, sessions });
    case 'laststanding':
      return handleLastStanding(interaction, { store, sessions });
    case 'minority':
      return handleMinority(interaction, { store, sessions });
    case 'wordguess':
      return handleWordguess(interaction, { store, sessions });
    case 'whoami':
      return handleWhoami(interaction, { store, sessions });
    case 'logo':
      return handleLogo(interaction, { store, sessions });
    case 'emojiquiz':
      return handleEmojiquiz(interaction, { store, sessions });
    case 'scramble':
      return handleScramble(interaction, { store, sessions });
    case 'followers':
      return handleFollowers(interaction, { store, sessions });
    case 'factorfake':
      return handleFactorfake(interaction, { store, sessions });
    case 'closest':
      return handleClosest(interaction, { store, sessions });
    case 'hotpotato':
      return handleHotpotato(interaction, { store, sessions });
    case 'tictactoe':
      return handleTicTacToe(interaction, { store });
    case 'fourinarow':
      return handleFourInARow(interaction, { store });
    case 'rps':
      return handleRps(interaction, { store });
    case 'dotsandboxes':
      return handleDots(interaction, { store });
    case 'matchsticks':
      return handleNim(interaction, { store });
    case 'fiveinarow':
      return handleGomoku(interaction, { store });
    case 'mancala':
      return handleMancala(interaction, { store });
    case 'higherlower':
      return handleHigherLower(interaction, { store });
    case 'hangman':
      return handleHangman(interaction, { store });
    case 'numberduel':
      return handleNumberDuel(interaction, { store });
    case 'reaction':
      return handleReaction(interaction, { store });
    case 'wouldyourather':
      return handleWouldYouRather(interaction);
    case 'play':
    case 'draw':
      return handleLaunch(interaction, web.noteLaunch);
    case 'leaderboard':
      return handleLeaderboard(interaction, store);
    case 'help':
      return handleHelp(interaction);
    case 'menu':
      return handleMenu(interaction);
    case 'privacy':
      return handlePrivacy(interaction, store, config.retentionDays);
    case 'server-data':
      return handleServerData(interaction, store);
    case 'mod':
      return handleMod(interaction, { sessions, web, chess });
    case 'tournament':
      return handleTournament(interaction, { chess });
    case 'event':
      return handleEvent(interaction, { events, board, chess });
    case 'music':
      return handleMusic(interaction, music);
  }
}

/** Chat games post and edit messages (with board images) in the channel, not only interaction replies. */
const CHAT_GAMES = new Set([
  'trivia', 'royale', 'laststanding', 'minority', 'wordguess', 'whoami', 'tictactoe', 'fourinarow', 'rps', 'dotsandboxes', 'matchsticks',
  'logo', 'emojiquiz', 'scramble', 'followers', 'factorfake', 'closest', 'hotpotato',
  'fiveinarow', 'mancala', 'higherlower', 'hangman', 'numberduel', 'reaction', 'wouldyourather',
]);

/** Names of channel permissions the bot lacks for running a chat game here (empty if all good). */
function missingChannelPermissions(interaction: ChatInputCommandInteraction): string[] {
  if (!CHAT_GAMES.has(interaction.commandName) || interaction.options.getSubcommand(false) === 'stop') return [];
  const perms = interaction.appPermissions;
  const inThread = interaction.channel?.isThread() ?? false;
  // The chat of a voice (or stage) channel is hidden from anyone without Connect, the bot included:
  // without it every post fails with "Missing Access" and the game stops after the lobby.
  const inVoice = interaction.channel?.isVoiceBased() ?? false;
  const needed: [bigint, string][] = [
    [PermissionFlagsBits.ViewChannel, 'View Channel'],
    ...(inVoice ? [[PermissionFlagsBits.Connect, 'Connect'] as [bigint, string]] : []),
    inThread ? [PermissionFlagsBits.SendMessagesInThreads, 'Send Messages in Threads'] : [PermissionFlagsBits.SendMessages, 'Send Messages'],
    [PermissionFlagsBits.AttachFiles, 'Attach Files'],
  ];
  return needed.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
}

/** Who did it, and where. Names only with AUDIT_INCLUDE_NAMES=true. */
function actor(i: Interaction): AuditFields {
  const names = auditLog().includeNames;
  return {
    guildId: i.guildId,
    guildName: names ? (i.guild?.name ?? undefined) : undefined,
    channelId: i.channelId,
    userId: i.user.id,
    userName: names ? i.user.username : undefined,
    locale: i.locale,
  };
}

/** Command options as `{ name: value }`; users, roles and channels as IDs. Subcommands are flattened. */
function optionValues(opts: readonly CommandInteractionOption[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const o of opts) {
    if (o.type === ApplicationCommandOptionType.Subcommand || o.type === ApplicationCommandOptionType.SubcommandGroup) Object.assign(out, optionValues(o.options ?? []));
    else if (o.type === ApplicationCommandOptionType.Attachment) out[o.name] = '[attachment]';
    else out[o.name] = o.value;
  }
  return out;
}

function auditInteraction(i: Interaction): void {
  if (i.isAutocomplete()) return; // every keystroke: too noisy
  if (i.isChatInputCommand()) return; // logged with its outcome below
  if (i.isButton()) audit('button', { ...actor(i), customId: i.customId, messageId: i.message.id });
  else if (i.isAnySelectMenu()) audit('select', { ...actor(i), customId: i.customId, values: i.values, messageId: i.message.id });
  else if (i.isModalSubmit()) audit('modal', { ...actor(i), customId: i.customId }); // never the typed text
  else if (i.isContextMenuCommand()) audit('context_menu', { ...actor(i), command: i.commandName, targetId: i.targetId });
}

function auditCommand(i: ChatInputCommandInteraction, outcome: string, started: number, error?: unknown): void {
  audit('command', {
    ...actor(i),
    command: i.commandName,
    group: i.options.getSubcommandGroup(false) ?? undefined,
    subcommand: i.options.getSubcommand(false) ?? undefined,
    options: optionValues(i.options.data),
    outcome,
    ms: Date.now() - started,
    error: error instanceof Error ? error.message : error ? String(error) : undefined,
  });
}

client.on(Events.InteractionCreate, async (interaction) => {
  auditInteraction(interaction);
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'tournament') return handleTournamentAutocomplete(interaction, { chess });
    if (interaction.commandName === 'event') return handleEventAutocomplete(interaction, { events });
    return handleAutocomplete(interaction, store);
  }
  if (interaction.isButton()) {
    if (isMusicButton(interaction.customId)) return handleMusicButton(interaction, music);
    // Sign-up buttons on event and tournament announcements outlive restarts, so they're handled here.
    // Every other button is handled by its game's collector.
    await board.handleButton(interaction).catch(async (err) => {
      log.error('Sign-up button failed', err);
      if (!interaction.replied) await interaction.reply({ content: 'Something went wrong. Please try again.', flags: MessageFlags.Ephemeral }).catch(() => {});
    });
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  const started = Date.now();
  const wait = commandCooldown.hit(interaction.user.id);
  if (wait > 0) {
    auditCommand(interaction, 'cooldown', started);
    await interaction.reply({ content: 'Slow down a little!', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  const missing = missingChannelPermissions(interaction);
  if (missing.length) {
    auditCommand(interaction, 'missing_permissions', started, missing.join(', '));
    await interaction
      .reply({ content: `I can't run games in this channel. Ask a server manager to give me: **${missing.join(', ')}**.`, flags: MessageFlags.Ephemeral })
      .catch(() => {});
    return;
  }
  try {
    await route(interaction);
    auditCommand(interaction, 'ok', started);
  } catch (err) {
    auditCommand(interaction, 'error', started, err);
    log.error(`/${interaction.commandName} failed`, err);
    const code = (err as { code?: number }).code;
    const content =
      code === 50001 || code === 50013
        ? "I don't have access to post here. Ask a server manager to give me **View Channel**, **Send Messages**, **Attach Files** and **Read Message History** in this channel (plus **Connect** in a voice channel's chat)."
        : 'Something went wrong. Please try again.';
    const reply = { content, flags: MessageFlags.Ephemeral } as const;
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

// Without an 'error' listener, a gateway error event would crash the process.
client.on(Events.Error, (err) => log.error('Discord client error', err));
client.on(Events.Warn, (msg) => log.warn(`Discord client warning: ${msg}`));
client.on(Events.ShardDisconnect, (e, id) => {
  log.warn(`Shard ${id} disconnected`);
  audit('bot.shard_disconnect', { shard: id, code: e.code });
});
client.on(Events.ShardResume, (id) => {
  log.info(`Shard ${id} resumed`);
  audit('bot.shard_resume', { shard: id });
});
// Server names aren't personal data, so they're always included here.
client.on(Events.GuildCreate, (g) => {
  log.info(`Joined a server (${client.guilds.cache.size} total)`);
  audit('guild.join', { guildId: g.id, guildName: g.name, members: g.memberCount, ownerId: g.ownerId, servers: client.guilds.cache.size });
});
client.on(Events.GuildDelete, (g) => {
  log.info(`Left a server (${client.guilds.cache.size} total)`);
  audit('guild.leave', { guildId: g.id, guildName: g.available ? g.name : undefined, servers: client.guilds.cache.size });
});

client.once(Events.ClientReady, (c) => {
  music?.start();
  log.info(`Logged in as ${c.user.tag} in ${c.guilds.cache.size} servers`);
  audit('bot.ready', { servers: c.guilds.cache.size, guilds: [...c.guilds.cache.values()].map((g) => ({ id: g.id, name: g.name, members: g.memberCount })) });
});

const purge = () => {
  try {
    const n = store.purgeOlderThan(config.retentionDays);
    if (n) log.info(`Retention: deleted ${n} expired score rows`);
  } catch (err) {
    log.error('Retention purge failed', err);
  }
};
purge();
setInterval(purge, 6 * 60 * 60 * 1000).unref();

// Chess tournaments are stored and survive restarts; games and who's online are in memory.
const chess = new ChessService({
  repo: store.chess(),
  record: (guildId, results) => store.record(guildId, 'chess', results),
  announce: (() => {
    const post = tournamentAnnouncer(client, () => board);
    return (ev: TourneyEvent) => {
      const { row } = ev;
      audit(`chess.tourney.${ev.kind}`, {
        guildId: row.scope,
        channelId: row.channel_id || null,
        userId: row.created_by,
        tourneyId: row.id,
        name: row.name,
        tc: row.tc,
        startsAt: new Date(row.starts_at).toISOString(),
        durationMin: row.duration_min,
        maxPlayers: row.max_players,
        players: 'players' in ev ? ev.players : undefined,
        playerIds: 'ids' in ev ? ev.ids : undefined,
        ranking: 'ranking' in ev ? ev.ranking : undefined,
      });
      post(ev);
    };
  })(),
  // Names are looked up when needed and never stored.
  resolveName: async (id) => {
    const user = await client.users.fetch(id).catch(() => null);
    return user ? cleanText(user.globalName || user.username, 32) || null : null;
  },
});
// Planned events and their sign-ups are stored; the board keeps announcements current and pings players.
const events = new EventService({ repo: store.events(), changed: eventAnnouncer(() => board) });
const board = new SignupBoard(discordPoster(client), store.posts());
board.register(chessSignupSource(chess));
board.register(eventSignupSource(events));
const web = startWebServer({ config, store, discord: client, chess });

// Music is optional and isolated: if Lavalink is missing or down, /music says so and nothing else changes.
let music: MusicService | null = null;
if (config.music) {
  try {
    music = new MusicService(client, config.music);
    const m = music;
    client.on(Events.Raw, (packet) => m.raw(packet));
    client.on(Events.VoiceStateUpdate, (oldState, newState) => {
      try {
        m.voiceStateChanged(oldState, newState);
      } catch (err) {
        log.warn('Music: voice state update failed', err);
      }
    });
  } catch (err) {
    log.error('Music: could not start, /music is off', err);
    music = null;
  }
}
await client.login(config.token);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} received, shutting down`);
  audit('bot.shutdown', { signal });
  sessions.stopAll();
  await music?.dispose().catch(() => {});
  chess.dispose();
  events.dispose();
  board.dispose();
  await web.close().catch(() => {});
  await client.destroy().catch(() => {});
  store.close();
  await auditLog().close().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error('Unhandled rejection', err));
