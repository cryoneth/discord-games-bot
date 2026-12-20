/**
 * Music playback through a Lavalink server. Everything here fails soft: if Lavalink is down,
 * YouTube blocks the server or a call throws, /music says so and the games keep running.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Client,
  type Message,
  type SendableChannels,
  type VoiceState,
} from 'discord.js';
import { LavalinkManager, type Player, type Track, type UnresolvedTrack } from 'lavalink-client';
import type { MusicConfig } from '../config.js';
import { audit } from '../util/audit.js';
import { log } from '../util/log.js';
import {
  DEFAULT_VOLUME,
  LeaveTimers,
  MAX_QUEUE,
  clampVolume,
  escapeTitle,
  formatDuration,
  idleReason,
  looksRelevant,
  loopLabel,
  nextLoop,
  parseQuery,
  progressBar,
  queuePage,
  type LoopMode,
  type QueueTrack,
  type SourceFlags,
} from './logic.js';

export const MUSIC_BUTTON_PREFIX = 'music:';
export type MusicButton = 'toggle' | 'skip' | 'stop' | 'loop';

/** Where the person asking is, as the command handler found it. */
export interface Caller {
  guildId: string;
  userId: string;
  /** Voice channel the caller is in, or null. */
  voiceChannelId: string | null;
  /** Channel the command was typed in; the now-playing card is posted there. */
  textChannelId: string;
}

/** Result of a /music action: text for the caller, and whether only they should see it. */
export interface Reply {
  content: string;
  ephemeral: boolean;
}

const say = (content: string, ephemeral = false): Reply => ({ content, ephemeral });

export const OFFLINE =
  "🎵 Music is offline right now: I can't reach the audio server. The games still work. Try again in a minute.";

function toQueueTrack(t: Track | UnresolvedTrack): QueueTrack {
  const requester = t.requester as { id?: string } | undefined;
  return {
    title: t.info.title ?? 'Unknown',
    author: t.info.author ?? '',
    duration: t.info.duration ?? 0,
    isStream: t.info.isStream ?? false,
    requesterId: requester?.id,
  };
}

export class MusicService {
  readonly flags: SourceFlags;
  private readonly manager: LavalinkManager;
  private readonly timers: LeaveTimers;
  /** The now-playing card per server, so it can be replaced when the song changes. */
  private readonly cards = new Map<string, Message>();
  private started = false;

  constructor(
    private readonly client: Client,
    cfg: MusicConfig,
  ) {
    this.flags = { spotify: cfg.spotify, appleMusic: cfg.appleMusic };
    this.timers = new LeaveTimers(cfg.idleMs, (guildId, reason) => void this.leave(guildId, reason === 'alone' ? 'everyone left' : 'nothing was playing'));
    this.manager = new LavalinkManager({
      nodes: [
        {
          id: 'main',
          host: cfg.host,
          port: cfg.port,
          authorization: cfg.password,
          // Keep trying forever: Lavalink may start after the bot, or restart for an update.
          retryAmount: Number.MAX_SAFE_INTEGER,
          retryDelay: 15_000,
          requestSignalTimeoutMS: 15_000,
        },
      ],
      sendToShard: (guildId, payload) => {
        try {
          this.client.guilds.cache.get(guildId)?.shard.send(payload);
        } catch (err) {
          log.warn('Music: voice payload not sent', err);
        }
      },
      autoSkip: true,
      autoSkipOnResolveError: true,
      // Without this, a failed fire-and-forget call inside the library becomes an unhandled rejection.
      catchLifeCycleRejections: true,
      // Only the requester's ID is kept with a track (no names or avatars).
      playerOptions: {
        defaultSearchPlatform: 'ytsearch',
        requesterTransformer: (r) => ({ id: (r as { id?: string } | undefined)?.id ?? null }),
        onDisconnect: { autoReconnect: false, destroyPlayer: true },
        maxErrorsPerTime: { threshold: 35_000, maxAmount: 3 },
      },
      queueOptions: { maxPreviousTracks: 5 },
      advancedOptions: { enableDebugEvents: false },
    });
    this.wire();
  }

  /** Call once the Discord client is ready. Never throws. */
  start(): void {
    if (this.started || !this.client.user) return;
    this.started = true;
    this.manager.init({ id: this.client.user.id, username: this.client.user.username }).catch((err) => log.error('Music: Lavalink init failed', err));
  }

  /** True when a Lavalink node is connected and can take requests. */
  get available(): boolean {
    try {
      return this.started && this.manager.useable;
    } catch {
      return false;
    }
  }

  /** Feed every gateway packet in: Lavalink needs the bot's voice server and state updates. */
  raw(packet: unknown): void {
    if (!this.started) return;
    this.manager.sendRawData(packet as Parameters<LavalinkManager['sendRawData']>[0]).catch((err) => log.warn('Music: raw voice update failed', err));
  }

  /** Someone joined, left or moved: start or cancel the "alone" timer for that server. */
  voiceStateChanged(oldState: VoiceState, newState: VoiceState): void {
    const guildId = newState.guild.id;
    const player = this.manager.getPlayer(guildId);
    if (!player) return;
    if (oldState.channelId !== player.voiceChannelId && newState.channelId !== player.voiceChannelId) return;
    this.refreshIdle(player);
  }

  private wire(): void {
    // An EventEmitter 'error' with no listener would crash the process.
    (this.manager as unknown as NodeJS.EventEmitter).on('error', (err: unknown) => log.error('Music: manager error', err));
    this.manager.nodeManager.on('error', (node, err) => log.warn(`Music: Lavalink node ${node.id} error`, err));
    this.manager.nodeManager.on('connect', (node) => {
      log.info(`Music: Lavalink node ${node.id} connected`);
      audit('music.node', { state: 'connected' });
    });
    this.manager.nodeManager.on('disconnect', (node, reason) => {
      log.warn(`Music: Lavalink node ${node.id} disconnected (${reason?.code ?? '?'} ${reason?.reason ?? ''})`);
      audit('music.node', { state: 'disconnected', code: reason?.code });
    });

    this.manager.on('trackStart', (player, track) => {
      this.refreshIdle(player);
      if (track) void this.postCard(player, track);
    });
    this.manager.on('queueEnd', (player) => {
      this.refreshIdle(player);
      void this.closeCard(player.guildId, '✅ The queue is finished. Add more with `/music play`.');
    });
    this.manager.on('trackError', (player, track, payload) => {
      // The exception carries a long multi-line trace per client; the first line is enough here.
      log.warn(`Music: track failed in ${player.guildId}: ${(payload.exception?.message ?? 'unknown error').split('\n')[0]}`);
      void this.notify(player, `⚠️ Couldn't play **${escapeTitle(track?.info.title ?? 'that song')}**, skipping it.${hint(payload.exception?.message)}`);
    });
    this.manager.on('trackStuck', (player, track) => {
      void this.notify(player, `⚠️ **${escapeTitle(track?.info.title ?? 'That song')}** got stuck, skipping it.`);
    });
    this.manager.on('playerDestroy', (player) => {
      this.timers.clear(player.guildId);
      void this.closeCard(player.guildId, '👋 Left the voice channel.');
    });
    this.manager.on('playerSocketClosed', (player, payload) => {
      log.warn(`Music: voice socket closed in ${player.guildId} (${payload.code} ${payload.reason ?? ''})`);
    });
  }

  private listeners(player: Player): number {
    const guild = this.client.guilds.cache.get(player.guildId);
    if (!guild || !player.voiceChannelId) return 0;
    const me = this.client.user?.id;
    // A member that isn't cached counts as a person: better to stay than to leave someone mid-song.
    return guild.voiceStates.cache.filter((s) => s.channelId === player.voiceChannelId && s.id !== me && !s.member?.user.bot).size;
  }

  private refreshIdle(player: Player): void {
    const playing = Boolean(player.queue.current) && player.playing;
    this.timers.update(player.guildId, idleReason({ listeners: this.listeners(player), playing, paused: player.paused }));
  }

  private async leave(guildId: string, why: string): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) return;
    await this.notify(player, `👋 Leaving the voice channel: ${why} for a while.`);
    await player.destroy(`idle: ${why}`).catch((err) => log.warn('Music: leaving failed', err));
  }

  // ── Commands ────────────────────────────────────────────────────────────────

  /** Checks shared by every control: a player exists and the caller is listening to it. */
  private controllable(c: Caller): { player: Player } | { reply: Reply } {
    if (!this.available) return { reply: say(OFFLINE, true) };
    const player = this.manager.getPlayer(c.guildId);
    if (!player || !player.connected) return { reply: say("Nothing's playing. Start something with `/music play`.", true) };
    if (c.voiceChannelId !== player.voiceChannelId) return { reply: say(`Join <#${player.voiceChannelId}> to control the music.`, true) };
    return { player };
  }

  async play(c: Caller, input: string, canJoin: (voiceChannelId: string) => string | null): Promise<Reply> {
    if (!this.available) return say(OFFLINE, true);
    const parsed = parseQuery(input, this.flags);
    if (!parsed.ok) return say(parsed.error, true);
    if (!c.voiceChannelId) return say('Join a voice channel first, then use `/music play`.', true);

    let player = this.manager.getPlayer(c.guildId);
    if (player?.connected && player.voiceChannelId !== c.voiceChannelId) {
      return say(`I'm already playing in <#${player.voiceChannelId}>. Join that channel, or someone there can \`/music stop\` first.`, true);
    }
    if (!player) {
      const problem = canJoin(c.voiceChannelId);
      if (problem) return say(problem, true);
      player = this.manager.createPlayer({
        guildId: c.guildId,
        voiceChannelId: c.voiceChannelId,
        textChannelId: c.textChannelId,
        selfDeaf: true,
        volume: DEFAULT_VOLUME,
      });
    }
    const fresh = !player.queue.current && player.queue.tracks.length === 0;
    try {
      if (!player.connected) await player.connect();
      // Links load as they are; song names try each search in order until one finds something.
      let res = await player.search(parsed.sources.length ? { query: parsed.query, source: parsed.sources[0] } : { query: parsed.query }, { id: c.userId });
      for (const [n, source] of parsed.sources.entries()) {
        if (n > 0) res = await player.search({ query: parsed.query, source }, { id: c.userId });
        const found = res.loadType !== 'error' && res.loadType !== 'empty' && res.tracks.length > 0;
        const isLast = n === parsed.sources.length - 1;
        if (!found || isLast) continue;
        // Earlier sources must match what was typed; the last one is taken as it is.
        const match = res.tracks.slice(0, 5).find((t) => looksRelevant(parsed.query, t.info.title, t.info.author ?? ''));
        if (match) {
          res = { ...res, tracks: [match] } as typeof res;
          break;
        }
      }
      if (res.loadType === 'error' || res.loadType === 'empty' || !res.tracks.length) {
        if (fresh) await player.destroy('nothing found').catch(() => {});
        const why = res.exception?.message;
        return say(res.loadType === 'error' ? `I couldn't load that.${hint(why)}` : `Nothing found for **${escapeTitle(input)}**.`, true);
      }
      const room = MAX_QUEUE - player.queue.tracks.length;
      if (room <= 0) return say(`The queue is full (${MAX_QUEUE} songs). Skip some or wait.`, true);
      const isList = res.loadType === 'playlist';
      const adding = isList ? res.tracks.slice(0, room) : [res.tracks[0]!];
      const wasPlaying = Boolean(player.queue.current);
      await player.queue.add(adding);
      if (!wasPlaying) await player.play();
      else this.refreshIdle(player);
      audit('music.play', { guildId: c.guildId, userId: c.userId, kind: parsed.kind, tracks: adding.length });
      if (isList) {
        const name = res.playlist?.name || res.playlist?.title || 'the playlist';
        const cut = res.tracks.length > adding.length ? ` (the first ${adding.length}; the queue holds ${MAX_QUEUE})` : '';
        return say(`📃 Added **${adding.length}** songs from **${escapeTitle(name)}**${cut}.`);
      }
      const t = toQueueTrack(adding[0]!);
      return wasPlaying
        ? say(`➕ Queued **${escapeTitle(t.title)}** · ${formatDuration(t.duration, t.isStream)} (#${player.queue.tracks.length} in the queue)`)
        : say(`🎵 Playing **${escapeTitle(t.title)}**`);
    } catch (err) {
      log.warn('Music: play failed', err);
      if (fresh) await player.destroy('play failed').catch(() => {});
      return say(`Something went wrong playing that.${hint(err instanceof Error ? err.message : '')}`, true);
    }
  }

  async skip(c: Caller): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    const { player } = r;
    const title = player.queue.current?.info.title;
    if (player.queue.tracks.length) await player.skip(0, false);
    else await player.stopPlaying(true, false);
    return say(`⏭ Skipped${title ? ` **${escapeTitle(title)}**` : ''}.`);
  }

  async setPaused(c: Caller, paused: boolean | 'toggle'): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    const { player } = r;
    if (!player.queue.current) return say("Nothing's playing.", true);
    const want = paused === 'toggle' ? !player.paused : paused;
    if (want === player.paused) return say(want ? 'Already paused.' : 'Already playing.', true);
    if (want) await player.pause();
    else await player.resume();
    this.refreshIdle(player);
    return say(want ? '⏸ Paused.' : '▶️ Resumed.');
  }

  async stop(c: Caller): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    await r.player.destroy('stopped by a listener');
    return say('⏹ Stopped, cleared the queue and left the voice channel.');
  }

  async setVolume(c: Caller, level: number): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    const v = clampVolume(level);
    await r.player.setVolume(v);
    return say(`🔊 Volume ${v}%.`);
  }

  async setLoop(c: Caller, mode: LoopMode | null): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    const next = mode ?? nextLoop(r.player.repeatMode);
    await r.player.setRepeatMode(next);
    return say(loopLabel(next));
  }

  async shuffle(c: Caller): Promise<Reply> {
    const r = this.controllable(c);
    if ('reply' in r) return r.reply;
    if (r.player.queue.tracks.length < 2) return say('Add a few more songs first.', true);
    await r.player.queue.shuffle();
    return say(`🔀 Shuffled ${r.player.queue.tracks.length} songs.`);
  }

  /** Read-only views work for anyone on the server, listening or not. */
  queue(guildId: string, page: number): Reply {
    if (!this.available) return say(OFFLINE, true);
    const player = this.manager.getPlayer(guildId);
    if (!player?.queue.current && !player?.queue.tracks.length) return say("Nothing's playing. Start something with `/music play`.", true);
    const current = player.queue.current ? toQueueTrack(player.queue.current) : null;
    return say(queuePage(current, player.queue.tracks.map(toQueueTrack), page, player.repeatMode).text, true);
  }

  nowPlaying(guildId: string): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } | Reply {
    if (!this.available) return say(OFFLINE, true);
    const player = this.manager.getPlayer(guildId);
    const track = player?.queue.current;
    if (!player || !track) return say("Nothing's playing. Start something with `/music play`.", true);
    return this.card(player, track);
  }

  /** ⏯ ⏭ ⏹ 🔁 on the now-playing card. Returns the refreshed card, or a reply for the presser only. */
  async button(c: Caller, which: MusicButton): Promise<{ card: ReturnType<MusicService['card']> | null; reply: Reply }> {
    let reply: Reply;
    if (which === 'toggle') reply = await this.setPaused(c, 'toggle');
    else if (which === 'skip') reply = await this.skip(c);
    else if (which === 'stop') reply = await this.stop(c);
    else reply = await this.setLoop(c, null);
    const player = this.manager.getPlayer(c.guildId);
    const track = player?.queue.current;
    // Skip and stop replace or close the card themselves.
    const card = !reply.ephemeral && player && track && (which === 'toggle' || which === 'loop') ? this.card(player, track) : null;
    return { card, reply };
  }

  // ── Now-playing card ────────────────────────────────────────────────────────

  private card(player: Player, track: Track): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
    const t = toQueueTrack(track);
    const pos = player.position;
    const embed = new EmbedBuilder()
      .setColor(0x1db954)
      .setAuthor({ name: player.paused ? '⏸ Paused' : '🎵 Now playing' })
      .setTitle((t.title.length > 100 ? t.title.slice(0, 99) + '…' : t.title) || 'Unknown')
      .setDescription(
        [
          t.author ? escapeTitle(t.author, 60) : null,
          t.isStream ? '🔴 LIVE' : `${progressBar(pos, t.duration)} \`${formatDuration(pos)} / ${formatDuration(t.duration)}\``,
          [t.requesterId ? `Requested by <@${t.requesterId}>` : null, `🔊 ${player.volume}%`, loopLabel(player.repeatMode), `${player.queue.tracks.length} up next`]
            .filter(Boolean)
            .join(' · '),
        ]
          .filter(Boolean)
          .join('\n'),
      );
    if (track.info.uri?.startsWith('https://')) embed.setURL(track.info.uri);
    if (track.info.artworkUrl?.startsWith('https://')) embed.setThumbnail(track.info.artworkUrl);
    const btn = (id: MusicButton, emoji: string, style = ButtonStyle.Secondary) =>
      new ButtonBuilder().setCustomId(MUSIC_BUTTON_PREFIX + id).setEmoji(emoji).setStyle(style);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      btn('toggle', player.paused ? '▶️' : '⏸️', player.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
      btn('skip', '⏭️'),
      btn('stop', '⏹️', ButtonStyle.Danger),
      btn('loop', player.repeatMode === 'track' ? '🔂' : '🔁', player.repeatMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary),
    );
    return { embeds: [embed], components: [row] };
  }

  /** Replaces the last card in that server with one for the song that just started. */
  private async postCard(player: Player, track: Track): Promise<void> {
    const old = this.cards.get(player.guildId);
    this.cards.delete(player.guildId);
    if (old) await old.delete().catch(() => {});
    const msg = await this.send(player, this.card(player, track));
    if (msg) this.cards.set(player.guildId, msg);
    else log.warn(`Music: now-playing card not posted in ${player.guildId} (no channel the bot can post in)`);
  }

  /**
   * Posts where /music play was typed; if the bot can't post there, in the voice channel's own
   * chat (which it can always see, having Connect). Returns the message, or null.
   */
  private async send(player: Player, payload: Parameters<SendableChannels['send']>[0]): Promise<Message | null> {
    for (const id of new Set([player.textChannelId, player.voiceChannelId])) {
      if (!id) continue;
      const channel = await this.client.channels.fetch(id).catch(() => null);
      if (!channel?.isSendable()) continue;
      const msg = await channel.send(payload).catch(() => null);
      if (msg) return msg;
    }
    return null;
  }

  /** Takes the buttons off the last card and says why it ended. */
  private async closeCard(guildId: string, text: string): Promise<void> {
    const msg = this.cards.get(guildId);
    this.cards.delete(guildId);
    if (!msg) return;
    await msg.edit({ content: text, components: [] }).catch(() => {});
  }

  private async notify(player: Player, text: string): Promise<void> {
    await this.send(player, { content: text });
  }

  /** Leave every voice channel (on shutdown). */
  async dispose(): Promise<void> {
    this.timers.clearAll();
    await Promise.allSettled([...this.manager.players.values()].map((p) => p.destroy('bot shutting down')));
  }
}

/** A short pointer when YouTube is refusing the server, which is the usual cause on a VPS. */
function hint(message: string | undefined): string {
  if (!message) return '';
  if (/sign in|bot|login|confirm|unavailable|403|429/i.test(message)) return ' YouTube may be blocking the server right now; an admin can check the music setup.';
  return '';
}
