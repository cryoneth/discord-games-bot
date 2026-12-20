/** Pure helpers for /music: no Discord or Lavalink objects, so they're easy to test. */

export type LoopMode = 'off' | 'track' | 'queue';

export const MAX_QUERY = 200;
export const MAX_QUEUE = 300;
export const MIN_VOLUME = 1;
export const MAX_VOLUME = 150;
export const DEFAULT_VOLUME = 80;
export const QUEUE_PAGE = 10;

/** 3:05, 1:02:03; streams have no length. */
export function formatDuration(ms: number, isStream = false): string {
  if (isStream) return 'LIVE';
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** ▬▬▬🔘▬▬▬ style bar for the now-playing card. */
export function progressBar(position: number, duration: number, width = 14): string {
  if (!(duration > 0)) return '▬'.repeat(width);
  const at = Math.min(width - 1, Math.max(0, Math.floor((position / duration) * width)));
  return '▬'.repeat(at) + '🔘' + '▬'.repeat(width - 1 - at);
}

export type ParsedQuery =
  | { ok: true; query: string; sources: SearchSource[]; kind: 'search' | 'url' }
  | { ok: false; error: string };

/**
 * Song names are searched on YouTube Music first: its results are the audio-only song uploads,
 * not music videos (no intros, skits or dialogue). Plain YouTube is the fallback for anything
 * YouTube Music doesn't have (podcasts, memes, live streams).
 */
export type SearchSource = 'ytmsearch' | 'ytsearch';
export const SEARCH_ORDER: SearchSource[] = ['ytmsearch', 'ytsearch'];

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);

/**
 * Whether a search result plausibly is what was asked for: at least half of the query's words
 * (3+ letters) appear in its title or artist. YouTube Music never comes back empty, so without
 * this "mrbeast last to leave" would play some unrelated song instead of falling back to YouTube.
 */
export function looksRelevant(query: string, title: string, author: string): boolean {
  const want = [...new Set(words(query))];
  if (!want.length) return true;
  const have = new Set(words(`${title} ${author}`));
  return want.filter((w) => have.has(w)).length * 2 >= want.length;
}

export interface SourceFlags {
  spotify: boolean;
  appleMusic: boolean;
}

const SPOTIFY = /^https?:\/\/(open\.spotify\.com|spotify\.link)\//i;
const APPLE = /^https?:\/\/music\.apple\.com\//i;
/** Link hosts Lavalink can load here. Anything else would make the server fetch an arbitrary URL. */
const ALLOWED_HOSTS = [
  /(^|\.)youtube\.com$/i,
  /^youtu\.be$/i,
  /(^|\.)soundcloud\.com$/i,
  /^on\.soundcloud\.com$/i,
  /(^|\.)bandcamp\.com$/i,
  /(^|\.)twitch\.tv$/i,
  /(^|\.)vimeo\.com$/i,
];

/** Turns what someone typed after /music play into a Lavalink query, or says why it can't be played. */
export function parseQuery(input: string, flags: SourceFlags): ParsedQuery {
  const text = input.trim().replace(/\s+/g, ' ');
  if (!text) return { ok: false, error: 'Type a song name or paste a link.' };
  if (text.length > MAX_QUERY) return { ok: false, error: `That's too long (max ${MAX_QUERY} characters).` };
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return { ok: false, error: "That link doesn't look right." };
    }
    if (SPOTIFY.test(text)) {
      return flags.spotify ? { ok: true, query: url.href, sources: [], kind: 'url' } : { ok: false, error: "Spotify links aren't turned on for this bot. Type the song name instead." };
    }
    if (APPLE.test(text)) {
      return flags.appleMusic ? { ok: true, query: url.href, sources: [], kind: 'url' } : { ok: false, error: "Apple Music links aren't turned on for this bot. Type the song name instead." };
    }
    if (!ALLOWED_HOSTS.some((re) => re.test(url.hostname))) {
      return { ok: false, error: 'I can play links from YouTube, SoundCloud, Bandcamp, Twitch and Vimeo, or type a song name.' };
    }
    return { ok: true, query: url.href, sources: [], kind: 'url' };
  }
  return { ok: true, query: text, sources: SEARCH_ORDER, kind: 'search' };
}

/** off → track → queue → off (the 🔁 button and /music loop without a mode). */
export function nextLoop(mode: LoopMode): LoopMode {
  return mode === 'off' ? 'track' : mode === 'track' ? 'queue' : 'off';
}

export function loopLabel(mode: LoopMode): string {
  return mode === 'track' ? '🔂 Looping this song' : mode === 'queue' ? '🔁 Looping the queue' : '➡️ Loop off';
}

export function clampVolume(v: number): number {
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, Math.round(v)));
}

/** Discord markdown would let a title like "**x**" or "[a](b)" change the message. */
export function escapeTitle(s: string, max = 80): string {
  const cut = s.length > max ? s.slice(0, max - 1) + '…' : s;
  return cut.replace(/([\\*_`~|>\[\]()<@#])/g, '\\$1');
}

export interface QueueTrack {
  title: string;
  author: string;
  duration: number;
  isStream: boolean;
  requesterId?: string;
}

/** One page of /music queue; pages count from 1 and are clamped to what exists. */
export function queuePage(current: QueueTrack | null, upcoming: QueueTrack[], page: number, loop: LoopMode): { text: string; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(upcoming.length / QUEUE_PAGE));
  const p = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  const lines: string[] = [];
  lines.push(current ? `**Now:** ${escapeTitle(current.title)} · ${formatDuration(current.duration, current.isStream)}` : '**Now:** nothing');
  if (!upcoming.length) lines.push('', 'The queue is empty. Add songs with `/music play`.');
  else {
    lines.push('');
    const start = (p - 1) * QUEUE_PAGE;
    upcoming.slice(start, start + QUEUE_PAGE).forEach((t, i) => {
      const who = t.requesterId ? ` · <@${t.requesterId}>` : '';
      lines.push(`\`${start + i + 1}.\` ${escapeTitle(t.title, 60)} · ${formatDuration(t.duration, t.isStream)}${who}`);
    });
    const total = upcoming.reduce((sum, t) => sum + (t.isStream ? 0 : t.duration), 0);
    lines.push('', `${upcoming.length} up next · ${formatDuration(total)} · page ${p}/${pages} · ${loopLabel(loop)}`);
  }
  return { text: lines.join('\n'), page: p, pages };
}

/** Why the bot should leave its voice channel soon, if it should. */
export type IdleReason = 'alone' | 'idle' | null;

export function idleReason(s: { listeners: number; playing: boolean; paused: boolean }): IdleReason {
  if (s.listeners === 0) return 'alone';
  if (!s.playing || s.paused) return 'idle';
  return null;
}

/**
 * One timer per server: started when the bot becomes idle or alone, cancelled when music
 * plays to someone again. Fires `onExpire(guildId, reason)` once.
 */
export class LeaveTimers {
  private readonly timers = new Map<string, { reason: Exclude<IdleReason, null>; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly ms: number,
    private readonly onExpire: (guildId: string, reason: Exclude<IdleReason, null>) => void,
  ) {}

  update(guildId: string, reason: IdleReason): void {
    const running = this.timers.get(guildId);
    if (!reason) return this.clear(guildId);
    // Already counting: keep the earlier start, even if it switched between idle and alone.
    if (running) {
      running.reason = reason;
      return;
    }
    const timer = setTimeout(() => {
      const t = this.timers.get(guildId);
      this.timers.delete(guildId);
      this.onExpire(guildId, t?.reason ?? reason);
    }, this.ms);
    timer.unref?.();
    this.timers.set(guildId, { reason, timer });
  }

  has(guildId: string): boolean {
    return this.timers.has(guildId);
  }

  clear(guildId: string): void {
    const t = this.timers.get(guildId);
    if (t) clearTimeout(t.timer);
    this.timers.delete(guildId);
  }

  clearAll(): void {
    for (const id of [...this.timers.keys()]) this.clear(id);
  }
}
