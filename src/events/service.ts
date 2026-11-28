import { randomUUID } from 'node:crypto';
import type { EventRepo, EventRow } from '../store.js';
import { log } from '../util/log.js';

export const EVENT_LIMITS = {
  titleLength: 60,
  noteLength: 300,
  /** 0 means no limit; otherwise at most this many. */
  maxPlayers: 250,
  maxAheadDays: 60,
  /** Scheduled events per server at once. */
  perScope: 20,
  /** Started events stay in `/event list` this long. */
  showStartedMs: 3 * 3_600_000,
  /** After a restart, events this late still start with a ping; later ones start silently. */
  lateStartMs: 30 * 60_000,
};

export interface EventInput {
  game: string;
  title: string;
  note: string;
  startsAt: number;
  maxPlayers: number;
  channelId: string;
  voiceChannelId: string;
}

export type EventChange =
  | { kind: 'created' | 'changed'; row: EventRow }
  | { kind: 'started'; row: EventRow; ids: string[]; late: boolean }
  | { kind: 'cancelled'; row: EventRow; ids: string[] };

export interface EventDeps {
  repo: EventRepo;
  /** Told about every change, to update announcements and ping players. */
  changed?(ev: EventChange): void;
  now?: () => number;
  /** Tests turn timers off and call `tick()` themselves. */
  timers?: boolean;
}

const clean = (x: unknown, max: number) =>
  typeof x === 'string' ? x.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Checks new event settings (or an edit of some of them). Returns an error message, or null. */
export function checkEventInput(s: Partial<EventInput>, now: number, opts: { signups?: number } = {}): string | null {
  if (s.title !== undefined && !clean(s.title, EVENT_LIMITS.titleLength)) return 'Give the event a title.';
  if (s.maxPlayers !== undefined) {
    if (!Number.isInteger(s.maxPlayers) || s.maxPlayers < 0 || s.maxPlayers > EVENT_LIMITS.maxPlayers) return `Max players must be between 2 and ${EVENT_LIMITS.maxPlayers} (or 0 for no limit).`;
    if (s.maxPlayers === 1) return 'Max players must be at least 2.';
    if (s.maxPlayers && opts.signups !== undefined && s.maxPlayers < opts.signups) return `${opts.signups} players have already signed up, so the limit can't go below that.`;
  }
  if (s.startsAt !== undefined) {
    if (!Number.isFinite(s.startsAt)) return 'That start time is not valid.';
    if (s.startsAt < now - 60_000) return 'The start time is in the past.';
    if (s.startsAt > now + EVENT_LIMITS.maxAheadDays * 86_400_000) return `Events can be scheduled up to ${EVENT_LIMITS.maxAheadDays} days ahead.`;
  }
  return null;
}

/**
 * Scheduled game nights: moderators plan them, members sign up ahead of time,
 * and at the start time everyone who signed up is told it's on. Stored, so
 * they survive restarts.
 */
export class EventService {
  private readonly ticker: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: EventDeps) {
    this.now = deps.now ?? Date.now;
    if (deps.timers !== false) {
      this.ticker = setInterval(() => {
        try {
          this.tick();
        } catch (err) {
          log.error('Event tick failed', err);
        }
      }, 10_000);
      this.ticker.unref();
    }
  }

  /** Scheduled events and those that started recently, by start time. */
  list(scope: string): EventRow[] {
    const since = this.now() - EVENT_LIMITS.showStartedMs;
    return this.deps.repo.list(scope).filter((r) => r.status === 'scheduled' || (r.status === 'started' && r.starts_at >= since));
  }

  get(scope: string, id: string): EventRow | null {
    const row = this.deps.repo.get(id);
    return row && row.scope === scope ? row : null;
  }

  /** Any event by ID, whatever server it's on (for the sign-up buttons, which check the server themselves). */
  byId(id: string): EventRow | null {
    return this.deps.repo.get(id);
  }

  /** Scheduled events on every server (for reminders). */
  scheduled(): EventRow[] {
    return this.deps.repo.scheduled();
  }

  signups(id: string): string[] {
    return this.deps.repo.signups(id);
  }

  create(scope: string, by: string, s: EventInput): { row: EventRow } | { error: string } {
    const now = this.now();
    const err = checkEventInput(s, now);
    if (err) return { error: err };
    if (this.deps.repo.list(scope).filter((r) => r.status === 'scheduled').length >= EVENT_LIMITS.perScope)
      return { error: `This server already has ${EVENT_LIMITS.perScope} upcoming events. Cancel one first.` };
    let id = randomUUID().slice(0, 6);
    while (this.deps.repo.get(id)) id = randomUUID().slice(0, 6);
    const row: EventRow = {
      id,
      scope,
      channel_id: s.channelId,
      voice_channel_id: s.voiceChannelId,
      created_by: by,
      game: s.game,
      title: clean(s.title, EVENT_LIMITS.titleLength),
      note: clean(s.note, EVENT_LIMITS.noteLength),
      starts_at: Math.max(now, Math.round(s.startsAt)),
      max_players: s.maxPlayers,
      status: 'scheduled',
      created_at: now,
      updated_at: now,
    };
    this.deps.repo.create(row);
    this.emit({ kind: 'created', row });
    return { row };
  }

  edit(scope: string, id: string, patch: Partial<EventInput>): string | null {
    const row = this.get(scope, id);
    if (!row) return 'That event no longer exists.';
    if (row.status !== 'scheduled') return 'That event has already started.';
    const err = checkEventInput(patch, this.now(), { signups: this.signups(id).length });
    if (err) return err;
    const next: Partial<EventRow> = { updated_at: this.now() };
    if (patch.title !== undefined) next.title = clean(patch.title, EVENT_LIMITS.titleLength);
    if (patch.note !== undefined) next.note = clean(patch.note, EVENT_LIMITS.noteLength);
    if (patch.game !== undefined) next.game = patch.game;
    if (patch.startsAt !== undefined) next.starts_at = Math.max(this.now(), Math.round(patch.startsAt));
    if (patch.maxPlayers !== undefined) next.max_players = patch.maxPlayers;
    if (patch.voiceChannelId !== undefined) next.voice_channel_id = patch.voiceChannelId;
    Object.assign(row, next);
    this.deps.repo.update(id, next);
    this.emit({ kind: 'changed', row });
    return null;
  }

  /** Cancels a scheduled event. Returns it, or null if it doesn't exist or already started. */
  cancel(scope: string, id: string): EventRow | null {
    const row = this.get(scope, id);
    if (!row || row.status !== 'scheduled') return null;
    row.status = 'cancelled';
    row.updated_at = this.now();
    this.deps.repo.update(id, { status: 'cancelled', updated_at: row.updated_at });
    this.emit({ kind: 'cancelled', row, ids: this.signups(id) });
    return row;
  }

  startNow(scope: string, id: string): string | null {
    const row = this.get(scope, id);
    if (!row) return 'That event no longer exists.';
    if (row.status !== 'scheduled') return 'That event has already started.';
    this.start(row, false);
    return null;
  }

  join(scope: string, id: string, userId: string): string | null {
    const row = this.get(scope, id);
    if (!row || row.status === 'cancelled') return 'That event no longer exists.';
    if (row.status !== 'scheduled') return 'That event has already started.';
    const ids = this.signups(id);
    if (ids.includes(userId)) return "You've already signed up.";
    if (row.max_players && ids.length >= row.max_players) return `It's full (${row.max_players} players).`;
    this.deps.repo.addSignup(id, userId, this.now());
    this.emit({ kind: 'changed', row });
    return null;
  }

  leave(scope: string, id: string, userId: string): string | null {
    const row = this.get(scope, id);
    if (!row || row.status === 'cancelled') return 'That event no longer exists.';
    if (row.status !== 'scheduled') return 'That event has already started.';
    if (!this.deps.repo.removeSignup(id, userId)) return "You haven't signed up for it.";
    this.emit({ kind: 'changed', row });
    return null;
  }

  tick(): void {
    const now = this.now();
    for (const row of this.deps.repo.due(now)) this.start(row, now - row.starts_at > EVENT_LIMITS.lateStartMs);
  }

  dispose(): void {
    if (this.ticker) clearInterval(this.ticker);
  }

  private start(row: EventRow, late: boolean): void {
    const now = this.now();
    row.status = 'started';
    row.starts_at = Math.min(row.starts_at, now);
    row.updated_at = now;
    this.deps.repo.update(row.id, { status: 'started', starts_at: row.starts_at, updated_at: now });
    this.emit({ kind: 'started', row, ids: this.signups(row.id), late });
  }

  private emit(ev: EventChange): void {
    try {
      this.deps.changed?.(ev);
    } catch (err) {
      log.warn('Event update failed', err);
    }
  }
}
