/**
 * Simulates arena chess tournaments through the real ChessService (fake clock,
 * no Discord) and reports how well pairing spreads opponents around.
 *
 *   npx tsx scripts/simulate-arena.ts                 # summary for 3..50 players
 *   npx tsx scripts/simulate-arena.ts --json out.json # also write per-size detail
 *   npx tsx scripts/simulate-arena.ts --players 5 --log  # print every pairing
 *
 * Each simulated player has a hidden rating; games last 1.5–9 minutes
 * (roughly 3+2 blitz) and the result follows the Elo expectation.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import type { ChessGame } from '../src/activity/chess/game.js';
import { ChessService, type ChessListener } from '../src/activity/chess/service.js';
import type { TimeControl } from '../src/shared/chess.js';
import { ScoreStore } from '../src/store.js';

interface Options {
  players: number;
  durationMin: number;
  tc: TimeControl;
  seed: number;
  log?: boolean;
  /** Share of players who drop out for a while mid-tournament. */
  churn?: number;
}

export interface SimResult {
  players: number;
  durationMin: number;
  games: number;
  /** Per player. */
  gamesPer: { min: number; avg: number; max: number };
  distinctOpp: { min: number; avg: number; max: number };
  /** Most games any one pair played against each other. */
  maxSamePair: number;
  /** Ideal: games spread as evenly as possible over everyone else. */
  idealMaxSamePair: number;
  /** A game against the same opponent as your previous game. */
  backToBack: number;
  backToBackPct: number;
  /** Seconds between the end of one game and the start of the next. */
  waitSec: { avg: number; p95: number; max: number };
  /** Share of the tournament each player spent at the board. */
  busyPct: number;
  pairingsLog: string[];
  /** opponent counts for small fields: [a][b] = games a vs b */
  matrix?: { ids: string[]; counts: number[][] };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stats = (xs: number[]) => ({
  min: Math.min(...xs),
  avg: Math.round((xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length)) * 10) / 10,
  max: Math.max(...xs),
});

export function simulate(o: Options): SimResult {
  const rnd = mulberry32(o.seed);
  const dir = mkdtempSync(join(tmpdir(), 'arena-sim-'));
  const store = new ScoreStore(dir);
  let t = Date.UTC(2026, 10, 27, 19, 0);
  const now = () => t;
  const ids = Array.from({ length: o.players }, (_, i) => `P${String(i + 1).padStart(2, '0')}`);
  const rating = new Map(ids.map((id) => [id, 1200 + Math.round((rnd() - 0.5) * 800)]));
  const online = new Set(ids);
  const games: { g: ChessGame; endAt: number; startedAt: number }[] = [];
  const listener: ChessListener = {
    scope: 'sim',
    has: (id) => online.has(id),
    gameChanged: (g) => {
      if (g.over || games.some((x) => x.g === g)) return;
      // A new pairing: play an opening at once so nobody loses on the first-move clock.
      const c = new Chess();
      for (let i = 0; i < 24 && !g.over; i++) {
        const moves = c.moves({ verbose: true });
        if (!moves.length) break;
        const m = moves[Math.floor(rnd() * moves.length)]!;
        c.move(m);
        const uci = m.from + m.to + (m.promotion ?? '');
        if (g.move(i % 2 ? g.black.id : g.white.id, uci)) break;
      }
      const len = (90 + rnd() * 450) * 1000;
      games.push({ g, startedAt: t, endAt: t + len });
    },
    lobbyChanged: () => {},
    notify: () => {},
  };
  const hold = process.env.HOLD_MS ? Number(process.env.HOLD_MS) : undefined;
  const svc = new ChessService({ repo: store.chess(), record: () => true, now, timers: false, rnd, rematchHoldMs: hold === undefined ? undefined : () => hold });
  svc.attach(listener);
  const res = svc.create('sim', '', 'MOD', { name: 'Sim', startsAt: t + 1000, durationMin: o.durationMin, tc: o.tc, maxPlayers: 50 });
  if (!('row' in res)) throw new Error(res.error);
  for (const id of ids) svc.join('sim', res.row.id, id);

  const endAt = t + 1000 + o.durationMin * 60_000;
  const pairCount = new Map<string, number>();
  const prevOpp = new Map<string, string>();
  const lastEnd = new Map<string, number>();
  const waits: number[] = [];
  const busy = new Map(ids.map((id) => [id, 0]));
  const perPlayer = new Map(ids.map((id) => [id, 0]));
  const opps = new Map(ids.map((id) => [id, new Set<string>()]));
  let backToBack = 0;
  let total = 0;
  const pairingsLog: string[] = [];
  const seen = new Set<ChessGame>();
  const away = new Map<string, number>();
  const clockStr = () => {
    const s = Math.round((t - (endAt - o.durationMin * 60_000)) / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  while (t < endAt + 15 * 60_000) {
    t += 1000;
    // Churn: someone steps away for 2–6 minutes.
    if (o.churn && rnd() < o.churn / 60) {
      const id = ids[Math.floor(rnd() * ids.length)]!;
      if (!away.has(id) && !svc.liveGameOf('sim', id)) {
        online.delete(id);
        away.set(id, t + (120 + rnd() * 240) * 1000);
        svc.presence('sim', id);
      }
    }
    for (const [id, back] of away) {
      if (t >= back) {
        away.delete(id);
        online.add(id);
        svc.presence('sim', id);
      }
    }
    for (const x of games) {
      if (x.g.over || t < x.endAt) continue;
      const rw = rating.get(x.g.white.id)!;
      const rb = rating.get(x.g.black.id)!;
      const pw = 1 / (1 + 10 ** ((rb - rw) / 400));
      const r = rnd();
      if (r < 0.08) {
        x.g.draw(x.g.white.id);
        x.g.draw(x.g.black.id, true);
      } else if (r < 0.08 + 0.92 * pw) x.g.resign(x.g.black.id);
      else x.g.resign(x.g.white.id);
      for (const id of [x.g.white.id, x.g.black.id]) {
        busy.set(id, busy.get(id)! + (t - x.startedAt));
        lastEnd.set(id, t);
      }
    }
    svc.tick();
    for (const x of games) {
      if (seen.has(x.g)) continue;
      seen.add(x.g);
      const [a, b] = [x.g.white.id, x.g.black.id];
      total++;
      const key = [a, b].sort().join('-');
      pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
      const again = prevOpp.get(a) === b;
      if (again) backToBack++;
      prevOpp.set(a, b);
      prevOpp.set(b, a);
      for (const [p, q] of [[a, b], [b, a]] as const) {
        perPlayer.set(p, perPlayer.get(p)! + 1);
        opps.get(p)!.add(q);
        const le = lastEnd.get(p);
        if (le !== undefined) waits.push((t - le) / 1000);
      }
      const line = `${clockStr()}  ${a} vs ${b}${again ? '   ← same opponent again' : ''}`;
      pairingsLog.push(line);
      if (o.log) console.log(line);
    }
    if (svc.get('sim', res.row.id)?.status === 'finished') break;
  }
  const finishedAt = t;
  {
  }
  svc.dispose();
  store.close();
  rmSync(dir, { recursive: true, force: true });

  waits.sort((x, y) => x - y);
  const n = o.players;
  // Spread total games over every possible pair as evenly as possible.
  const idealMaxSamePair = Math.max(1, Math.ceil(total / ((n * (n - 1)) / 2)));
  const out: SimResult = {
    players: n,
    durationMin: o.durationMin,
    games: total,
    gamesPer: stats([...perPlayer.values()]),
    distinctOpp: stats([...opps.values()].map((s) => s.size)),
    maxSamePair: Math.max(0, ...pairCount.values()),
    idealMaxSamePair,
    backToBack,
    backToBackPct: total ? Math.round((backToBack / total) * 1000) / 10 : 0,
    waitSec: {
      avg: waits.length ? Math.round(waits.reduce((s, x) => s + x, 0) / waits.length) : 0,
      p95: waits.length ? Math.round(waits[Math.floor(waits.length * 0.95)]!) : 0,
      max: waits.length ? Math.round(waits.at(-1)!) : 0,
    },
    busyPct: Math.round(([...busy.values()].reduce((s, x) => s + x, 0) / (n * (finishedAt - (endAt - o.durationMin * 60_000)))) * 100),
    pairingsLog,
  };
  if (n <= 10) {
    out.matrix = {
      ids,
      counts: ids.map((a) => ids.map((b) => (a === b ? 0 : (pairCount.get([a, b].sort().join('-')) ?? 0)))),
    };
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const sizes = arg('--players') ? [Number(arg('--players'))] : [3, 4, 5, 6, 8, 10, 20, 30, 50];
  const durationMin = Number(arg('--minutes') ?? 30);
  const runs = Number(arg('--runs') ?? 5);
  const churn = Number(arg('--churn') ?? 0);
  const results: SimResult[] = [];
  console.log(`Arena simulation: ${durationMin} min, 3+2, ${runs} runs per size${churn ? `, churn ${churn}/min` : ''}\n`);
  console.log('players  games  games/player  opponents/player  max vs same (ideal)  back-to-back  wait avg/p95/max s  at board');
  for (const players of sizes) {
    const rs = Array.from({ length: runs }, (_, i) => simulate({ players, durationMin, tc: '3+2', seed: 1000 + i * 7919 + players, log: Boolean(process.argv.includes('--log')) && i === 0, churn }));
    const avg = (f: (r: SimResult) => number) => Math.round((rs.reduce((s, r) => s + f(r), 0) / rs.length) * 10) / 10;
    const worst = (f: (r: SimResult) => number) => Math.max(...rs.map(f));
    console.log(
      [
        String(players).padStart(7),
        String(avg((r) => r.games)).padStart(6),
        `${avg((r) => r.gamesPer.min)}–${avg((r) => r.gamesPer.max)}`.padStart(13),
        `${avg((r) => r.distinctOpp.avg)} of ${players - 1}`.padStart(17),
        `${worst((r) => r.maxSamePair)} (${worst((r) => r.idealMaxSamePair)})`.padStart(20),
        `${avg((r) => r.backToBackPct)}%`.padStart(13),
        `${avg((r) => r.waitSec.avg)}/${avg((r) => r.waitSec.p95)}/${worst((r) => r.waitSec.max)}`.padStart(19),
        `${avg((r) => r.busyPct)}%`.padStart(9),
      ].join(' '),
    );
    results.push(rs[0]!);
  }
  const out = arg('--json');
  if (out) writeFileSync(out, JSON.stringify(results, null, 2));
}
