import { arenaPoints } from '../../shared/chess.js';

export interface Waiting {
  id: string;
  score: number;
  /** Games as white minus games as black. */
  colorBalance: number;
  /** How long they've been waiting for this pairing. */
  waitedMs: number;
  /** Opponents in this tournament, most recent first. */
  recent: readonly string[];
}

export interface PairOptions {
  rnd?: () => number;
  /**
   * Players who just played each other are held apart for up to this long,
   * waiting for someone new to free up. After that a rematch is allowed.
   */
  rematchWaitMs: number;
  /** Active players who are mid-game right now and will free up soon. */
  busy: number;
}

/** Waiting pools up to this size are matched exactly; bigger ones greedily. */
const EXACT_POOL = 14;

/** How long players who just played each other wait for someone new, by time control. */
export function rematchWaitMs(baseMs: number, incMs: number): number {
  // About one whole game (both clocks), 1–10 minutes. Simulations
  // (scripts/simulate-arena.ts) show shorter holds bring rematches back in
  // small fields while barely cutting the average wait.
  const sideMs = baseMs + 40 * incMs;
  return Math.min(600_000, Math.max(60_000, 2 * sideMs));
}

/**
 * Arena pairing. Everyone waiting is ranked by score and matched to keep
 * games close in rank while spreading opponents around:
 *
 * - Never your previous opponent while someone else could free up soon
 *   (held up to `rematchWaitMs`); a rematch only happens when nobody else is
 *   left to play, or after waiting that long.
 * - Opponents you've played more often, or more recently, cost more.
 * - Whoever has waited longest is paired first when the count is odd.
 *
 * Games end in pairs, so the two players of a finished game are often the
 * only ones waiting; without the hold they would play each other all night.
 * Returns [white, black] pairs.
 */
export function pairUp(waiting: readonly Waiting[], opts: PairOptions): [string, string][] {
  const rnd = opts.rnd ?? Math.random;
  const pool = waiting
    .map((w) => ({ w, r: rnd() }))
    .sort((a, b) => b.w.score - a.w.score || a.r - b.r)
    .map((x) => x.w);
  const n = pool.length;
  if (n < 2) return [];
  const othersCanFree = opts.busy > 0;
  // cost[i][j], or null when the pair may not play yet.
  const cost: (number | null)[][] = pool.map(() => Array<number | null>(n).fill(null));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = pool[i]!;
      const b = pool[j]!;
      const c = pairCost(a, b, j - i, n, othersCanFree, opts.rematchWaitMs);
      cost[i]![j] = cost[j]![i] = c;
    }
  }
  const matched = n <= EXACT_POOL ? exactMatch(cost, n) : greedyMatch(cost, n);
  return matched.map(([i, j]) => {
    const a = pool[i]!;
    const b = pool[j]!;
    const aWhite = a.colorBalance < b.colorBalance || (a.colorBalance === b.colorBalance && rnd() < 0.5);
    return aWhite ? [a.id, b.id] : [b.id, a.id];
  });
}

function pairCost(a: Waiting, b: Waiting, rankGap: number, poolSize: number, othersCanFree: boolean, holdMs: number): number | null {
  const lastA = a.recent[0] === b.id;
  const lastB = b.recent[0] === a.id;
  let cost = 0;
  if (lastA || lastB) {
    // Just played each other: wait for someone new while that's possible.
    if (othersCanFree && Math.min(a.waitedMs, b.waitedMs) < holdMs) return null;
    cost += 1000;
  }
  const times = count(a.recent, b.id);
  cost += times * 12;
  // Played recently (2nd or 3rd game back) costs a little more.
  const ago = Math.min(idx(a.recent, b.id), idx(b.recent, a.id));
  if (ago === 1) cost += 6;
  else if (ago === 2) cost += 3;
  // Close in rank, scaled so big fields still pair neighbours.
  cost += (rankGap / Math.max(1, poolSize - 1)) * 10;
  // Prefer pairing people who've waited longer (up to two minutes).
  cost -= (Math.min(a.waitedMs, 120_000) + Math.min(b.waitedMs, 120_000)) / 24_000;
  return cost;
}

const count = (xs: readonly string[], x: string) => xs.reduce((s, y) => s + (y === x ? 1 : 0), 0);
const idx = (xs: readonly string[], x: string) => {
  const i = xs.indexOf(x);
  return i < 0 ? Infinity : i;
};

/** Most pairs, then lowest total cost. Bitmask DP; pools are small. */
function exactMatch(cost: (number | null)[][], n: number): [number, number][] {
  const memo = new Map<number, { pairs: number; cost: number; pick: [number, number] | null; skip: boolean }>();
  const full = (1 << n) - 1;
  const solve = (used: number): { pairs: number; cost: number } => {
    if (used === full) return { pairs: 0, cost: 0 };
    const hit = memo.get(used);
    if (hit) return hit;
    let i = 0;
    while (used & (1 << i)) i++;
    // Option 1: i sits this round out.
    const rest = solve(used | (1 << i));
    let best = { pairs: rest.pairs, cost: rest.cost, pick: null as [number, number] | null, skip: true };
    for (let j = i + 1; j < n; j++) {
      if (used & (1 << j)) continue;
      const c = cost[i]![j];
      if (c == null) continue;
      const r = solve(used | (1 << i) | (1 << j));
      const pairs = r.pairs + 1;
      const total = r.cost + c;
      if (pairs > best.pairs || (pairs === best.pairs && total < best.cost - 1e-9)) best = { pairs, cost: total, pick: [i, j], skip: false };
    }
    memo.set(used, best);
    return best;
  };
  solve(0);
  const out: [number, number][] = [];
  let used = 0;
  while (used !== full) {
    const step = memo.get(used);
    if (!step) break;
    if (step.pick) {
      out.push(step.pick);
      used |= (1 << step.pick[0]) | (1 << step.pick[1]);
    } else {
      let i = 0;
      while (used & (1 << i)) i++;
      used |= 1 << i;
    }
  }
  return out;
}

/** Cheapest allowed pairs first, then a swap pass so held-apart players still get someone. */
function greedyMatch(cost: (number | null)[][], n: number): [number, number][] {
  const edges: [number, number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (cost[i]![j] !== null) edges.push([cost[i]![j]!, i, j]);
  edges.sort((a, b) => a[0] - b[0]);
  const partner = Array<number>(n).fill(-1);
  for (const [, i, j] of edges) {
    if (partner[i] !== -1 || partner[j] !== -1) continue;
    partner[i] = j;
    partner[j] = i;
  }
  // Two unpaired players who may not play each other: break up a pair to fit both in.
  const free = () => partner.map((p, i) => (p === -1 ? i : -1)).filter((i) => i >= 0);
  let changed = true;
  while (changed) {
    changed = false;
    const f = free();
    outer: for (let x = 0; x < f.length; x++) {
      for (let y = x + 1; y < f.length; y++) {
        const u = f[x]!;
        const v = f[y]!;
        for (let p = 0; p < n; p++) {
          const q = partner[p]!;
          if (q === -1 || p > q) continue;
          for (const [s, t] of [[p, q], [q, p]] as const) {
            if (cost[u]![s] !== null && cost[v]![t] !== null) {
              partner[u] = s;
              partner[s] = u;
              partner[v] = t;
              partner[t] = v;
              changed = true;
              break outer;
            }
          }
        }
      }
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) if (partner[i]! > i) out.push([i, partner[i]!]);
  return out;
}

export interface EntryStats {
  score: number;
  wins: number;
  draws: number;
  losses: number;
  games: number;
  streak: number;
  sheet: number[];
}

/** Applies one finished game to a player's tournament stats. Returns the points scored. */
export function applyResult(e: EntryStats, outcome: 'win' | 'draw' | 'loss', opts: { berserk: boolean; plies: number }): number {
  const { points, streak } = arenaPoints(outcome, e.streak, opts);
  e.score += points;
  e.streak = streak;
  e.games++;
  if (outcome === 'win') e.wins++;
  else if (outcome === 'draw') e.draws++;
  else e.losses++;
  e.sheet.push(points);
  if (e.sheet.length > 60) e.sheet.splice(0, e.sheet.length - 60);
  return points;
}

/** Final order: score, then wins, then fewer games (a better rate), then who joined first. */
export function rankEntries<T extends EntryStats & { joinedAt: number }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => b.score - a.score || b.wins - a.wins || a.games - b.games || a.joinedAt - b.joinedAt);
}
