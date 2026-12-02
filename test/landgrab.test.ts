import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoomResult } from '../src/activity/base.js';
import { LandEngine, type Snake } from '../src/activity/games/landgrab-engine.js';
import { LandGrabRoom } from '../src/activity/games/landgrab.js';
import { BOMB_FUSE_MS, Cause, decodeRle, DEFAULT_LAND_SETTINGS, encodeRle, GIFT_SIZE, LAND_SPEED_MS, mapSide, validLandSettings, type LandEvent, type LandStateMessage } from '../src/shared/landgrab.js';

const UP = 0;
const RIGHT = 1;
const DOWN = 2;
const LEFT = 3;

/** Seeded so spawns are repeatable. */
function rng(seed = 1) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

function world(...spots: [number, number, number][]): { e: LandEngine; s: Snake[] } {
  return worldWith({}, ...spots);
}

function worldWith(rules: Partial<LandEngine['rules']>, ...spots: [number, number, number][]): { e: LandEngine; s: Snake[] } {
  const e = new LandEngine(40, rng(), rules);
  const s = spots.map(([x, y, d], k) => {
    const snake = e.add(`P${k}`);
    e.placeAt(snake.i, x, y, d);
    return snake;
  });
  return { e, s };
}

/** Steer `s` to `dir`, then step `n` times. */
function go(e: LandEngine, s: Snake, dir: number, n: number, each?: () => void) {
  e.turn(s.i, dir);
  const all: number[] = [];
  for (let k = 0; k < n; k++) {
    each?.();
    all.push(...e.step().d);
  }
  return all;
}

test('RLE round-trips the map', () => {
  const cells = new Uint8Array([0, 0, 0, 3, 3, 1, 0, 0, 7]);
  const out = new Uint8Array(cells.length);
  decodeRle(encodeRle(cells), out);
  assert.deepEqual(out, cells);
});

test('the map grows with the crowd, within limits', () => {
  assert.equal(mapSide(1), 40);
  assert.ok(mapSide(20) > mapSide(5));
  assert.equal(mapSide(100), 200);
});

test('a fresh player gets a 5×5 square', () => {
  const { s } = world([10, 10, RIGHT]);
  assert.equal(s[0]!.cells, 25);
});

test('closing a loop claims the trail and everything inside it', () => {
  const { e, s } = world([10, 10, RIGHT]);
  const a = s[0]!;
  go(e, a, RIGHT, 4); // (14,10), trail at x 13–14
  assert.equal(a.trail.length, 2);
  go(e, a, DOWN, 3); // (14,13)
  go(e, a, LEFT, 4); // (10,13)
  assert.equal(a.trail.length, 9);
  go(e, a, UP, 1); // back on own land at (10,12)
  assert.equal(a.trail.length, 0);
  // 25 start + 9 trail + 2 enclosed cells at (13,11) and (13,12).
  assert.equal(a.cells, 36);
  assert.equal(e.owner[11 * 40 + 13], a.i);
  assert.equal(e.trailOf.reduce((n, v) => n + v, 0), 0);
});

test('running over a trail knocks out its owner, who loses their land', () => {
  // A heads right out of its land; B sits below and drives up through A's trail.
  const { e, s } = world([10, 10, RIGHT], [16, 20, UP]);
  const [a, b] = [s[0]!, s[1]!];
  e.turn(a.i, RIGHT);
  // After 6 ticks A's trail covers x 13–16 on row 10 and B has climbed to (16,14).
  for (let k = 0; k < 6; k++) e.step();
  assert.equal(a.alive, true);
  const ko: number[] = [];
  for (let k = 0; k < 4; k++) ko.push(...e.step().d);
  assert.deepEqual(ko, [a.i, b.i, Cause.Cut]);
  assert.equal(a.alive, false);
  assert.equal(a.cells, 0);
  assert.equal(b.kills, 1);
  assert.equal(b.alive, true);
});

test('a knocked-out player’s land stays empty, even when it sits inside yours', () => {
  const { e, s } = world([10, 10, RIGHT], [30, 30, RIGHT]);
  const [a, b] = [s[0]!, s[1]!];
  const own = e as unknown as { setOwner(c: number, i: number): void; kill(s: Snake, by: number, cause: number): void };
  // A's land rings B's square (x/y 28–32) on every side.
  for (let k = 27; k <= 33; k++) for (const c of [27 * 40 + k, 33 * 40 + k, k * 40 + 27, k * 40 + 33]) own.setOwner(c, a.i);
  own.kill(b, a.i, Cause.Cut);
  assert.equal(e.owner[30 * 40 + 30], 0);
  // A closes a small loop somewhere else. The hole B left is not part of it.
  go(e, a, RIGHT, 4);
  go(e, a, DOWN, 3);
  go(e, a, LEFT, 4);
  go(e, a, UP, 1);
  assert.equal(a.trail.length, 0);
  assert.equal(e.owner[11 * 40 + 13], a.i);
  for (let y = 28; y <= 32; y++) for (let x = 28; x <= 32; x++) assert.equal(e.owner[y * 40 + x], 0, `(${x},${y})`);
});

test('with the killer-takes-it mode, a cut hands the victim’s land to the killer', () => {
  // Same cut as above: B drives up through A's trail.
  const { e, s } = worldWith({ steal: true }, [10, 10, RIGHT], [16, 20, UP]);
  const [a, b] = [s[0]!, s[1]!];
  e.turn(a.i, RIGHT);
  const ko: number[] = [];
  for (let k = 0; k < 10; k++) ko.push(...e.step().d);
  assert.deepEqual(ko, [a.i, b.i, Cause.Cut]);
  assert.equal(a.cells, 0);
  assert.equal(b.cells, 50);
  assert.equal(e.owner[10 * 40 + 10], b.i);
});

test('own goals and players leaving never hand land to anyone', () => {
  const self = worldWith({ steal: true }, [10, 10, RIGHT], [30, 30, LEFT]);
  const a = self.s[0]!;
  go(self.e, a, RIGHT, 4);
  go(self.e, a, DOWN, 2);
  go(self.e, a, LEFT, 1);
  go(self.e, a, UP, 2);
  assert.equal(a.alive, false);
  assert.equal(self.e.owner[10 * 40 + 10], 0);
  self.e.deactivate(self.s[1]!.i);
  assert.equal(self.e.owner[30 * 40 + 30], 0);
});

test('respawn wait scales with speed, and settings need every option', () => {
  const { e, s } = worldWith({ respawnTicks: 5 }, [10, 10, RIGHT]);
  const a = s[0]!;
  go(e, a, RIGHT, 4);
  go(e, a, DOWN, 2);
  go(e, a, LEFT, 1);
  go(e, a, UP, 2);
  assert.equal(a.alive, false);
  for (let k = 0; k < 5; k++) e.step();
  assert.equal(a.alive, true);
  assert.ok(validLandSettings(DEFAULT_LAND_SETTINGS));
  assert.equal(DEFAULT_LAND_SETTINGS.loot, 'killer');
  assert.ok(!validLandSettings({ minutes: 3, bots: 3 }));
  assert.ok(!validLandSettings({ ...DEFAULT_LAND_SETTINGS, speed: 'ludicrous' }));
});

test('your own trail knocks you out; the map edge just stops you', () => {
  const self = world([10, 10, RIGHT]);
  const a = self.s[0]!;
  go(self.e, a, RIGHT, 4);
  go(self.e, a, DOWN, 2);
  go(self.e, a, LEFT, 1);
  const ko = go(self.e, a, UP, 1); // (13,11) is still open ground
  assert.deepEqual(ko, []);
  // One more step up lands on its own trail at (13,10).
  assert.deepEqual(go(self.e, a, UP, 1), [a.i, 0, Cause.Self]);

  // Land is x/y 1–5. Heading left from (3,3) it steps out to x=0, then the edge holds it there.
  const wall = world([3, 3, LEFT]);
  const w = wall.s[0]!;
  assert.deepEqual(go(wall.e, w, LEFT, 6), []);
  assert.equal(w.alive, true);
  assert.equal(w.x, 0);
  // Turning gets it moving again, and it can still close the loop back into (2,5).
  go(wall.e, w, DOWN, 3);
  go(wall.e, w, RIGHT, 2);
  go(wall.e, w, UP, 1);
  assert.equal(w.trail.length, 0);
  assert.ok(w.cells > 25);
});

test('head-on on open ground knocks out both; on your own land you survive', () => {
  const open = world([10, 20, RIGHT], [26, 20, LEFT]);
  const ko: number[] = [];
  for (let k = 0; k < 10 && open.s.some((s) => s.alive); k++) ko.push(...open.e.step().d);
  assert.equal(open.s[0]!.alive, false);
  assert.equal(open.s[1]!.alive, false);

  // B drives into A's land and meets A's head there.
  const home = world([10, 20, RIGHT], [18, 20, LEFT]);
  const [a, b] = [home.s[0]!, home.s[1]!];
  // A stays home: it turns around inside its square every tick.
  const cycle = [RIGHT, DOWN, LEFT, UP];
  let k = 0;
  while (b.alive && k < 12) {
    home.e.turn(a.i, cycle[k % 4]!);
    home.e.step();
    k++;
  }
  assert.equal(b.alive, false);
  assert.equal(a.alive, true);
});

test('taking all of someone’s land knocks them out', () => {
  const { e, s } = world([10, 20, UP], [20, 20, RIGHT]);
  const [a, b] = [s[0]!, s[1]!];
  // B circles inside its own square while A draws a box around it.
  const cycle = [RIGHT, DOWN, LEFT, UP];
  let k = 0;
  const circle = () => e.turn(b.i, cycle[k++ % 4]!);
  const ko = [...go(e, a, UP, 4, circle), ...go(e, a, RIGHT, 14, circle), ...go(e, a, DOWN, 8, circle), ...go(e, a, LEFT, 14, circle)];
  assert.deepEqual(ko, []);
  assert.equal(b.cells, 25);
  const last = go(e, a, UP, 2, circle);
  assert.deepEqual(last, [b.i, a.i, Cause.Land]);
  assert.equal(b.alive, false);
  assert.equal(a.kills, 1);
  assert.ok(a.cells > 25 + 25);
});

test('walking into someone waiting at the edge on their own land knocks you out', () => {
  // A sits against the left edge inside its land; B drives into it.
  const { e, s } = world([2, 20, LEFT], [12, 20, LEFT]);
  const [a, b] = [s[0]!, s[1]!];
  let ko: number[] = [];
  for (let k = 0; k < 12 && b.alive; k++) ko = ko.concat(e.step().d);
  assert.equal(a.alive, true);
  assert.equal(b.alive, false);
  assert.deepEqual(ko, [b.i, a.i, Cause.HeadOn]);
});

test('knocked out players come back after a while', () => {
  const { e, s } = world([10, 10, RIGHT]);
  const a = s[0]!;
  go(e, a, RIGHT, 4);
  go(e, a, DOWN, 2);
  go(e, a, LEFT, 1);
  go(e, a, UP, 2);
  assert.equal(a.alive, false);
  for (let k = 0; k < 30; k++) e.step();
  assert.equal(a.alive, true);
  assert.equal(a.cells, 25);
});

test('turning back on yourself is ignored', () => {
  const { e, s } = world([20, 20, RIGHT]);
  e.turn(s[0]!.i, LEFT);
  e.step();
  assert.equal(s[0]!.dir, RIGHT);
  assert.equal(s[0]!.x, 21);
});

test('bots play for a while without breaking the world', () => {
  const e = new LandEngine(60, rng(7));
  for (let k = 0; k < 8; k++) e.add(`Bot ${k}`, { bot: true });
  for (let k = 0; k < 2000; k++) e.step();
  // Land counts always match the map.
  const counts = new Map<number, number>();
  for (const o of e.owner) if (o) counts.set(o, (counts.get(o) ?? 0) + 1);
  for (const s of e.snakes.values()) assert.equal(s.cells, counts.get(s.i) ?? 0, s.name);
  // Trails on the map are exactly the alive players' trails.
  const trail = new Map<number, number>();
  e.trailOf.forEach((t) => t && trail.set(t, (trail.get(t) ?? 0) + 1));
  for (const s of e.snakes.values()) assert.equal(s.trail.length, trail.get(s.i) ?? 0, s.name);
  assert.ok([...e.snakes.values()].some((s) => s.peak > 25), 'bots should grab some land');
});

// ── Crazy mode ─────────────────────────────────────────────────────────────

const FUSE = Math.round(BOMB_FUSE_MS / LAND_SPEED_MS.normal);

test('crazy mode settings: off by default, older clients without it still work', () => {
  assert.equal(DEFAULT_LAND_SETTINGS.chaos, 'off');
  assert.ok(validLandSettings({ ...DEFAULT_LAND_SETTINGS, chaos: 'crazy' }));
  const { chaos: _, ...older } = DEFAULT_LAND_SETTINGS;
  assert.ok(validLandSettings(older));
  assert.ok(!validLandSettings({ ...DEFAULT_LAND_SETTINGS, chaos: 'bananas' }));
});

test('a bomb clears land in its blast and knocks out anyone caught in it', () => {
  const { e, s } = worldWith({ chaos: true }, [10, 10, RIGHT], [30, 30, RIGHT]);
  const [a, b] = [s[0]!, s[1]!];
  // A heads out right, leaving a trail at x 13–14; the bomb lands near the trail's end.
  e.turn(a.i, RIGHT);
  e.step();
  e.step();
  e.step();
  e.step();
  e.turn(a.i, DOWN);
  e.placeItem('bomb', 14, 16);
  const events: LandEvent[] = [];
  const ko: number[] = [];
  for (let k = 0; k < FUSE && a.alive; k++) {
    const t = e.step();
    events.push(...(t.e ?? []));
    ko.push(...t.d);
  }
  assert.ok(events.some((ev) => ev.k === 'boom'));
  assert.deepEqual(ko.slice(0, 3), [a.i, 0, Cause.Bomb]);
  assert.equal(a.alive, false);
  // Everything within the blast went back to nobody; B, far away, is fine.
  assert.equal(e.owner[16 * 40 + 14], 0);
  assert.equal(b.alive, true);
  assert.equal(b.cells, 25);
  assert.equal(e.items.size, 0);
});

test('a bomb that wipes out all your land knocks you out', () => {
  const { e, s } = worldWith({ chaos: true }, [20, 20, RIGHT]);
  const a = s[0]!;
  e.placeItem('bomb', 20, 20);
  // A drives away but its whole 5×5 square sits in the blast.
  e.turn(a.i, UP);
  const ko: number[] = [];
  for (let k = 0; k < FUSE; k++) ko.push(...e.step().d);
  assert.deepEqual(ko, [a.i, 0, Cause.Bomb]);
});

test('a ghost’s trail can’t be cut', () => {
  // Same setup as the cut test: B drives up through A's trail.
  const { e, s } = worldWith({ chaos: true }, [10, 10, RIGHT], [16, 20, UP]);
  const [a, b] = [s[0]!, s[1]!];
  e.placeItem('ghost', 13, 10);
  e.turn(a.i, RIGHT);
  const events: LandEvent[] = [];
  const ko: number[] = [];
  for (let k = 0; k < 10; k++) {
    const t = e.step();
    events.push(...(t.e ?? []));
    ko.push(...t.d);
  }
  assert.ok(events.some((ev) => ev.k === 'take' && ev.i === a.i));
  assert.deepEqual(ko, []);
  assert.equal(a.alive, true);
  assert.equal(b.alive, true);
  // A's trail is still A's where B crossed it.
  assert.equal(e.trailOf[10 * 40 + 16], a.i);
});

test('a gift box gives a square of land and brings your trail home', () => {
  const { e, s } = worldWith({ chaos: true }, [10, 10, RIGHT]);
  const a = s[0]!;
  e.placeItem('gift', 20, 10);
  go(e, a, RIGHT, 8); // reaches (18,10)
  assert.ok(a.trail.length > 0);
  go(e, a, RIGHT, 2); // (20,10): the gift
  assert.equal(a.trail.length, 0);
  // 25 start + the trail outside the gift (x 13–16) + the 7×7 gift around (20,10).
  assert.equal(a.cells, 25 + 4 + GIFT_SIZE * GIFT_SIZE);
  assert.equal(e.owner[13 * 40 + 23], a.i);
  assert.equal(e.trailOf.reduce((n, v) => n + v, 0), 0);
  assert.equal(e.items.size, 0);
});

test('crazy mode drops things in now and then; classic never does', () => {
  const run = (chaos: boolean) => {
    const e = new LandEngine(60, rng(3), { chaos });
    for (let k = 0; k < 6; k++) e.add(`Bot ${k}`, { bot: true });
    let n = 0;
    for (let k = 0; k < 1500; k++) n += e.step().e?.filter((ev) => ev.k === 'item').length ?? 0;
    return n;
  };
  assert.equal(run(false), 0);
  assert.ok(run(true) >= 10);
});

// ── Room ───────────────────────────────────────────────────────────────────

function player() {
  const inbox: ({ t: string } & Record<string, any>)[] = [];
  return { conn: { send: (m: unknown) => inbox.push(m as never) }, inbox, state: () => [...inbox].reverse().find((m) => m.t === 'state') as LandStateMessage };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('land grab room: countdown, ticks, late joiners, results', async () => {
  let results: RoomResult[] = [];
  const room = new LandGrabRoom({ instanceId: 'i', guildId: 'g', channelId: null, onGameEnd: (r) => (results = r) }, 5, 10, 60);
  const a = player();
  const b = player();
  room.join({ id: 'a', name: 'A' }, a.conn);
  room.join({ id: 'b', name: 'B' }, b.conn);
  room.handle('a', { t: 'settings', settings: { minutes: 2, bots: 3, speed: 'fast', loot: 'killer' } });
  room.handle('a', { t: 'start' });
  assert.equal(room.currentPhase, 'countdown');
  assert.ok(a.inbox.some((m) => m.t === 'snap'));
  assert.equal(room.world!.snakes.size, 5);
  assert.ok(a.state().you > 0);
  await wait(30);
  assert.equal(room.currentPhase, 'playing');
  room.handle('a', { t: 'turn', d: 2 });
  const late = player();
  room.join({ id: 'c', name: 'C' }, late.conn);
  assert.ok(late.inbox.some((m) => m.t === 'snap'));
  assert.ok(a.inbox.some((m) => m.t === 'roster'));
  assert.ok(late.state().you > 0);
  await wait(250);
  assert.ok(a.inbox.some((m) => m.t === 'tk'));
  assert.equal(room.currentPhase, 'finished');
  const final = a.state();
  assert.equal(final.results?.length, 6);
  // Bots never reach the leaderboard.
  assert.deepEqual(results.map((r) => r.userId).sort(), ['a', 'b', 'c']);
  room.dispose();
});

test('land grab room: leaving mid-game clears your land, coming back respawns you', async () => {
  const room = new LandGrabRoom({ instanceId: 'i', guildId: 'g', channelId: null, onGameEnd: () => {} }, 5, 5, 60_000);
  const a = player();
  const b = player();
  room.join({ id: 'a', name: 'A' }, a.conn);
  room.join({ id: 'b', name: 'B' }, b.conn);
  room.handle('a', { t: 'settings', settings: { minutes: 2, bots: 0, speed: 'normal', loot: 'none' } });
  room.handle('a', { t: 'start' });
  await wait(20);
  const idx = b.state().you;
  room.leave('b', b.conn);
  assert.equal(room.world!.snakes.get(idx)!.cells, 0);
  assert.equal(room.world!.snakes.get(idx)!.active, false);
  room.join({ id: 'b', name: 'B' }, b.conn);
  assert.equal(room.world!.snakes.get(idx)!.cells, 25);
  assert.equal(b.state().you, idx);
  room.dispose();
});
