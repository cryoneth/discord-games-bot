/**
 * Land Grab messages and constants. Shared by browser and server.
 *
 * The map is a square grid. Each cell has an owner (0 = nobody, otherwise a
 * player's index). The server moves everyone one cell per tick and sends a
 * small `tk` message with what changed; clients replay it on their own copy.
 */

/** Tick length at normal speed. */
export const LAND_TICK_MS = 110;
/** Side of the starting square of land. */
export const LAND_SPAWN_SIZE = 5;
/** Time between being knocked out and coming back with a fresh square. */
export const LAND_RESPAWN_MS = 3000;
export const LAND_COUNTDOWN_MS = 3000;
export const LAND_MAX_PLAYERS = 100;

/** Up, right, down, left. */
export const DIRS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];
export const opposite = (d: number) => (d + 2) % 4;

/** Map side for this many snakes on the board: roughly 450 cells each. */
export function mapSide(count: number): number {
  return Math.max(40, Math.min(200, Math.round(Math.sqrt(Math.max(1, count) * 450))));
}

export type LandSpeed = 'normal' | 'fast' | 'super';
/** What happens to a knocked-out player's land: the killer takes it, or it goes back to nobody. */
export type LandLoot = 'killer' | 'none';

export interface LandSettings {
  minutes: number;
  bots: number;
  speed: LandSpeed;
  loot: LandLoot;
}
export const LAND_OPTIONS = {
  minutes: [2, 3, 5],
  bots: [0, 3, 6],
  speed: ['normal', 'fast', 'super'],
  loot: ['killer', 'none'],
} as const;
export const DEFAULT_LAND_SETTINGS: LandSettings = { minutes: 3, bots: 3, speed: 'normal', loot: 'killer' };

/** Milliseconds per tick (one cell of movement) at each speed. */
export const LAND_SPEED_MS: Record<LandSpeed, number> = { normal: LAND_TICK_MS, fast: 80, super: 55 };

/** Respawn wait in ticks, so it lasts about the same time at every speed. */
export const landRespawnTicks = (tickMs: number) => Math.round(LAND_RESPAWN_MS / tickMs);

export function validLandSettings(x: unknown): x is LandSettings {
  if (!x || typeof x !== 'object') return false;
  const s = x as Record<string, unknown>;
  const has = (list: readonly unknown[], v: unknown) => list.includes(v);
  return has(LAND_OPTIONS.minutes, s.minutes) && has(LAND_OPTIONS.bots, s.bots) && has(LAND_OPTIONS.speed, s.speed) && has(LAND_OPTIONS.loot, s.loot);
}

/** Why someone was knocked out. */
export const Cause = {
  /** No longer used: the edge stops you instead. Kept so the numbers don't shift. */
  Wall: 0,
  /** Someone ran over their trail. */
  Cut: 1,
  /** Ran over their own trail. */
  Self: 2,
  HeadOn: 3,
  /** All their land was taken. */
  Land: 4,
  Left: 5,
} as const;
export type Cause = (typeof Cause)[keyof typeof Cause];

export type LandPhase = 'lobby' | 'countdown' | 'playing' | 'finished';

export interface RosterEntry {
  /** Index on the map (owner value). Never reused within a game. */
  i: number;
  name: string;
  bot: boolean;
  /** Discord user ID for people, null for bots. */
  id: string | null;
}

export interface LandResult {
  i: number;
  name: string;
  bot: boolean;
  id: string | null;
  /** Land held when the clock ran out. */
  cells: number;
  peak: number;
  kills: number;
  deaths: number;
}

export interface LandPlayerView {
  id: string;
  name: string;
  score: number;
  connected: boolean;
  host: boolean;
}

export interface LandStateMessage {
  t: 'state';
  now: number;
  phase: LandPhase;
  players: LandPlayerView[];
  settings: LandSettings;
  /** Countdown end (countdown) or game end (playing). */
  endsAt: number | null;
  /** Your index on the map, 0 when you're not on it. */
  you: number;
  /** Final standings, best first (finished only). */
  results: LandResult[] | null;
  side: number;
}

/** Full picture of the map, sent when a game starts or someone (re)connects. */
export interface LandSnapMessage {
  t: 'snap';
  side: number;
  tick: number;
  /** Run-length encoded owners: value, count, value, count… */
  owners: number[];
  roster: RosterEntry[];
  /** Alive players: index, x, y, direction, then their trail cells. */
  snakes: { i: number; x: number; y: number; d: number; trail: number[] }[];
  /** Players waiting to respawn: index and the tick they come back. */
  dead: [number, number][];
}

/**
 * One step. `p`: every alive player as index, x, y, direction (flat).
 * `o`: cells whose owner changed as cell, owner (flat).
 * `d`: knockouts as victim, killer (0 = nobody), cause (flat).
 * Clients apply `o`, then `d`, then `p`.
 */
export interface LandTickMessage {
  t: 'tk';
  k: number;
  p: number[];
  o: number[];
  d: number[];
}

export interface LandRosterMessage {
  t: 'roster';
  roster: RosterEntry[];
}

export type LandServerMessage = LandStateMessage | LandSnapMessage | LandTickMessage | LandRosterMessage;

export type LandClientMessage = { t: 'start' } | { t: 'settings'; settings: LandSettings } | { t: 'turn'; d: number } | { t: 'chat'; text: string };

export function encodeRle(cells: ArrayLike<number>): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < cells.length) {
    const v = cells[i]!;
    let n = 1;
    while (i + n < cells.length && cells[i + n] === v) n++;
    out.push(v, n);
    i += n;
  }
  return out;
}

export function decodeRle(rle: readonly number[], into: { length: number; [i: number]: number }): void {
  let at = 0;
  for (let k = 0; k + 1 < rle.length && at < into.length; k += 2) {
    const v = rle[k]!;
    const end = Math.min(into.length, at + rle[k + 1]!);
    for (; at < end; at++) into[at] = v;
  }
}
