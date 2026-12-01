import { Cause, DIRS, encodeRle, LAND_SPAWN_SIZE, LAND_SPEED_MS, landRespawnTicks, opposite, type LandSnapMessage, type LandTickMessage, type RosterEntry } from '../../shared/landgrab.js';

/** Random number in [0, 1). Injectable so tests are repeatable. */
export type Rng = () => number;

export interface Snake {
  i: number;
  name: string;
  bot: boolean;
  id: string | null;
  /** On the map (or waiting to respawn). False once the player left. */
  active: boolean;
  alive: boolean;
  x: number;
  y: number;
  dir: number;
  /** Turns waiting for the next ticks (keeps quick double turns). */
  queue: number[];
  /** Cells walked outside own land, in order. The head is the last one while outside. */
  trail: number[];
  cells: number;
  peak: number;
  kills: number;
  deaths: number;
  respawnAt: number;
  bot_: BotMind | null;
}

interface BotMind {
  /** Last own cell before heading out: where to come back to. */
  home: number;
  /** Steps out before the first turn, then along, then back. */
  out: number;
  along: number;
  side: 1 | 3;
  steps: number;
  homing: boolean;
}

export interface LandRules {
  /** The killer takes a knocked-out player's land (otherwise it goes back to nobody). */
  steal: boolean;
  respawnTicks: number;
}

const MAX_QUEUE = 3;
const HALF = Math.floor(LAND_SPAWN_SIZE / 2);

/**
 * The whole game world. One cell per tick for everyone, all moves resolved
 * at once: cut trails, head-on crashes and walls first, then land captures.
 */
export class LandEngine {
  readonly owner: Uint8Array;
  readonly trailOf: Uint8Array;
  readonly snakes = new Map<number, Snake>();
  tick = 0;
  private nextIndex = 1;
  private changes: number[] = [];
  private knockouts: number[] = [];

  readonly rules: LandRules;

  constructor(
    readonly side: number,
    private readonly rng: Rng = Math.random,
    rules: Partial<LandRules> = {},
  ) {
    this.rules = { steal: false, respawnTicks: landRespawnTicks(LAND_SPEED_MS.normal), ...rules };
    this.owner = new Uint8Array(side * side);
    this.trailOf = new Uint8Array(side * side);
  }

  get full(): boolean {
    return this.nextIndex > 255;
  }

  add(name: string, opts: { bot?: boolean; id?: string | null } = {}): Snake {
    if (this.full) throw new Error('map is full');
    const s: Snake = {
      i: this.nextIndex++,
      name,
      bot: opts.bot ?? false,
      id: opts.id ?? null,
      active: true,
      alive: false,
      x: 0,
      y: 0,
      dir: 0,
      queue: [],
      trail: [],
      cells: 0,
      peak: 0,
      kills: 0,
      deaths: 0,
      respawnAt: 0,
      bot_: opts.bot ? { home: 0, out: 0, along: 0, side: 1, steps: 0, homing: false } : null,
    };
    this.snakes.set(s.i, s);
    this.spawn(s);
    return s;
  }

  /** A player left: their land goes back to nobody and they stop respawning. */
  deactivate(i: number): void {
    const s = this.snakes.get(i);
    if (!s || !s.active) return;
    if (s.alive) this.kill(s, 0, Cause.Left);
    s.active = false;
  }

  /** A player came back: they get a fresh square right away. */
  activate(i: number): void {
    const s = this.snakes.get(i);
    if (!s || s.active) return;
    s.active = true;
    s.queue = [];
    this.spawn(s);
  }

  turn(i: number, d: number): void {
    const s = this.snakes.get(i);
    if (!s || !s.active || !Number.isInteger(d) || d < 0 || d > 3) return;
    if (s.queue.length >= MAX_QUEUE) s.queue.shift();
    s.queue.push(d);
  }

  roster(): RosterEntry[] {
    return [...this.snakes.values()].map((s) => ({ i: s.i, name: s.name, bot: s.bot, id: s.id }));
  }

  snapshot(): Omit<LandSnapMessage, 't' | 'roster'> {
    const snakes = [...this.snakes.values()].filter((s) => s.alive).map((s) => ({ i: s.i, x: s.x, y: s.y, d: s.dir, trail: [...s.trail] }));
    const dead = [...this.snakes.values()].filter((s) => s.active && !s.alive).map((s): [number, number] => [s.i, s.respawnAt]);
    return { side: this.side, tick: this.tick, owners: encodeRle(this.owner), snakes, dead };
  }

  /** Moves everyone one cell. Changes made between ticks (spawns from joins) go out with this one. */
  step(): Omit<LandTickMessage, 't'> {
    this.tick++;
    for (const s of this.snakes.values()) {
      if (s.active && !s.alive && s.respawnAt <= this.tick) this.spawn(s);
    }
    const alive = [...this.snakes.values()].filter((s) => s.alive);
    for (const s of alive) {
      if (s.bot_) this.think(s);
      while (s.queue.length) {
        const d = s.queue.shift()!;
        if (d !== s.dir && d !== opposite(s.dir)) {
          s.dir = d;
          break;
        }
      }
    }

    // Where everyone wants to go. The map edge doesn't knock you out: you wait against it until you turn.
    const next = new Map<Snake, number>();
    const blocked: Snake[] = [];
    const doomed = new Map<Snake, { by: number; cause: Cause }>();
    const doom = (s: Snake, by: number, cause: Cause) => {
      if (!doomed.has(s)) doomed.set(s, { by, cause });
    };
    for (const s of alive) {
      const [dx, dy] = DIRS[s.dir]!;
      const x = s.x + dx;
      const y = s.y + dy;
      if (x < 0 || y < 0 || x >= this.side || y >= this.side) blocked.push(s);
      else next.set(s, y * this.side + x);
    }
    // Running over a trail (as it was before this tick) knocks out its owner.
    for (const [s, c] of next) {
      const t = this.trailOf[c]!;
      if (!t) continue;
      if (t === s.i) doom(s, 0, Cause.Self);
      else doom(this.snakes.get(t)!, s.i, Cause.Cut);
    }
    // Head-on: whoever is on their own land survives; otherwise everyone involved is out.
    // Someone waiting at the edge counts as being where they stand.
    const at = new Map<number, Snake[]>();
    for (const [s, c] of next) at.set(c, [...(at.get(c) ?? []), s]);
    for (const s of blocked) {
      const c = s.y * this.side + s.x;
      at.set(c, [...(at.get(c) ?? []), s]);
    }
    for (const [c, group] of at) {
      if (group.length < 2) continue;
      const home = group.filter((s) => this.owner[c] === s.i);
      for (const s of group) {
        if (home.length === 1 && home[0] === s) continue;
        const other = home[0] ?? group.find((g) => g !== s)!;
        doom(s, other.i, Cause.HeadOn);
      }
    }
    // Passing through each other: both outside their land means both out.
    for (const [a, ca] of next) {
      for (const [b, cb] of next) {
        if (a.i >= b.i || ca !== b.y * this.side + b.x || cb !== a.y * this.side + a.x) continue;
        if (this.owner[ca] !== a.i) doom(a, b.i, Cause.HeadOn);
        if (this.owner[cb] !== b.i) doom(b, a.i, Cause.HeadOn);
      }
    }
    for (const [s, { by, cause }] of doomed) if (s.alive) this.kill(s, by, cause);

    // Survivors move, then close their loops.
    for (const [s, c] of next) {
      if (!s.alive) continue;
      s.x = c % this.side;
      s.y = Math.floor(c / this.side);
      if (this.owner[c] === s.i) {
        if (s.trail.length) this.capture(s);
      } else {
        this.trailOf[c] = s.i;
        s.trail.push(c);
      }
    }

    const p: number[] = [];
    for (const s of this.snakes.values()) {
      if (s.cells > s.peak) s.peak = s.cells;
      if (s.alive) p.push(s.i, s.x, s.y, s.dir);
    }
    const out = { k: this.tick, p, o: this.changes, d: this.knockouts };
    this.changes = [];
    this.knockouts = [];
    return out;
  }

  // ── Rules ────────────────────────────────────────────────────────────────

  private setOwner(c: number, i: number): void {
    const prev = this.owner[c]!;
    if (prev === i) return;
    if (prev) this.snakes.get(prev)!.cells--;
    this.owner[c] = i;
    if (i) this.snakes.get(i)!.cells++;
    this.changes.push(c, i);
  }

  private kill(s: Snake, by: number, cause: Cause): void {
    s.alive = false;
    s.deaths++;
    s.respawnAt = this.tick + this.rules.respawnTicks;
    s.queue = [];
    for (const c of s.trail) if (this.trailOf[c] === s.i) this.trailOf[c] = 0;
    s.trail = [];
    // Their land goes to whoever knocked them out (if that mode is on and the killer is still standing), or back to nobody.
    const heir = this.rules.steal && by && by !== s.i && cause !== Cause.Left && this.snakes.get(by)?.alive ? by : 0;
    if (s.cells > 0) for (let c = 0; c < this.owner.length; c++) if (this.owner[c] === s.i) this.setOwner(c, heir);
    if (by && by !== s.i) {
      const killer = this.snakes.get(by);
      if (killer) killer.kills++;
    }
    this.knockouts.push(s.i, by === s.i ? 0 : by, cause);
  }

  /** Back home with a trail: it becomes land, and so does everything it encloses. */
  private capture(s: Snake): void {
    const trail = s.trail;
    for (const c of trail) {
      if (this.trailOf[c] === s.i) this.trailOf[c] = 0;
      this.setOwner(c, s.i);
    }
    s.trail = [];
    const n = this.side;
    let x0 = n;
    let y0 = n;
    let x1 = -1;
    let y1 = -1;
    for (let c = 0; c < this.owner.length; c++) {
      if (this.owner[c] !== s.i) continue;
      const x = c % n;
      const y = (c - x) / n;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x1 < 0) return;
    // Flood the box around the land (one ring wider, which may lie off the map) from outside.
    // Whatever the flood can't reach is enclosed. The map edge never counts as a wall.
    const bx = x0 - 1;
    const by = y0 - 1;
    const w = x1 - x0 + 3;
    const h = y1 - y0 + 3;
    const seen = new Uint8Array(w * h);
    const mine = (lx: number, ly: number) => {
      const x = lx + bx;
      const y = ly + by;
      return x >= 0 && y >= 0 && x < n && y < n && this.owner[y * n + x] === s.i;
    };
    const stack: number[] = [0];
    seen[0] = 1;
    while (stack.length) {
      const l = stack.pop()!;
      const lx = l % w;
      const ly = (l - lx) / w;
      for (const [dx, dy] of DIRS) {
        const ax = lx + dx;
        const ay = ly + dy;
        if (ax < 0 || ay < 0 || ax >= w || ay >= h) continue;
        const a = ay * w + ax;
        if (seen[a] || mine(ax, ay)) continue;
        seen[a] = 1;
        stack.push(a);
      }
    }
    // Only pockets the new trail closes off are claimed. Older holes in your land (like the
    // empty patch a knocked-out player leaves behind) stay empty until you loop around them.
    const losers = new Set<Snake>();
    const pocket: number[] = [];
    for (const t of trail) {
      const tx = (t % n) - bx;
      const ty = Math.floor(t / n) - by;
      for (const [dx, dy] of DIRS) {
        const sx = tx + dx;
        const sy = ty + dy;
        if (sx < 1 || sy < 1 || sx >= w - 1 || sy >= h - 1) continue;
        const a = sy * w + sx;
        if (seen[a] || mine(sx, sy)) continue;
        seen[a] = 1;
        pocket.push(a);
        while (pocket.length) {
          const l = pocket.pop()!;
          const lx = l % w;
          const ly = (l - lx) / w;
          const c = (ly + by) * n + (lx + bx);
          const prev = this.owner[c]!;
          if (prev) losers.add(this.snakes.get(prev)!);
          this.setOwner(c, s.i);
          for (const [ex, ey] of DIRS) {
            const qx = lx + ex;
            const qy = ly + ey;
            const q = qy * w + qx;
            if (qx < 0 || qy < 0 || qx >= w || qy >= h || seen[q] || mine(qx, qy)) continue;
            seen[q] = 1;
            pocket.push(q);
          }
        }
      }
    }
    // Losing every last cell of land knocks you out.
    for (const l of losers) if (l.alive && l.cells === 0) this.kill(l, s.i, Cause.Land);
  }

  /** Puts a player's fresh square at a chosen spot (tests). */
  placeAt(i: number, cx: number, cy: number, dir: number): void {
    const s = this.snakes.get(i)!;
    for (const c of s.trail) if (this.trailOf[c] === s.i) this.trailOf[c] = 0;
    for (let c = 0; c < this.owner.length; c++) if (this.owner[c] === s.i) this.setOwner(c, 0);
    this.spawn(s, [cx, cy]);
    s.dir = dir;
  }

  private spawn(s: Snake, at?: [number, number]): void {
    const n = this.side;
    // Keep a few cells of room between a fresh square and the edge.
    const lo = HALF + 4;
    const hi = n - HALF - 5;
    const free = (cx: number, cy: number, strict: boolean) => {
      for (let y = cy - HALF; y <= cy + HALF; y++)
        for (let x = cx - HALF; x <= cx + HALF; x++) {
          const c = y * n + x;
          if (this.trailOf[c] || (strict && this.owner[c])) return false;
        }
      if (!strict) return true;
      for (const o of this.snakes.values()) if (o.alive && o !== s && Math.abs(o.x - cx) + Math.abs(o.y - cy) < 10) return false;
      return true;
    };
    const roll = () => lo + Math.floor(this.rng() * (hi - lo + 1));
    let cx = at?.[0] ?? roll();
    let cy = at?.[1] ?? roll();
    for (let tries = 0; !at && tries < 400; tries++) {
      const strict = tries < 300;
      if (free(cx, cy, strict)) break;
      cx = roll();
      cy = roll();
    }
    const losers = new Set<Snake>();
    for (let y = cy - HALF; y <= cy + HALF; y++)
      for (let x = cx - HALF; x <= cx + HALF; x++) {
        const c = y * n + x;
        const prev = this.owner[c]!;
        if (prev && prev !== s.i) losers.add(this.snakes.get(prev)!);
        this.setOwner(c, s.i);
      }
    s.alive = true;
    s.x = cx;
    s.y = cy;
    // Face the middle of the map, so nobody spawns heading straight for the edge.
    const dx = n / 2 - cx;
    const dy = n / 2 - cy;
    s.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    s.trail = [];
    s.queue = [];
    if (s.cells > s.peak) s.peak = s.cells;
    if (s.bot_) Object.assign(s.bot_, { home: cy * n + cx, homing: false, steps: 0 });
    for (const l of losers) if (l.alive && l.cells === 0) this.kill(l, 0, Cause.Land);
  }

  // ── Bots ─────────────────────────────────────────────────────────────────

  /** Simple loops out of their land: out, along, back. Cuts trails next to them, heads home when someone's close. */
  private think(s: Snake): void {
    const m = s.bot_!;
    const n = this.side;
    const here = s.y * n + s.x;
    const cellAt = (d: number): number | null => {
      const x = s.x + DIRS[d]![0];
      const y = s.y + DIRS[d]![1];
      return x < 0 || y < 0 || x >= n || y >= n ? null : y * n + x;
    };
    const safe = (d: number) => {
      const c = cellAt(d);
      return c !== null && this.trailOf[c] !== s.i;
    };
    const options = [s.dir, (s.dir + 1) % 4, (s.dir + 3) % 4].filter(safe);
    if (!options.length) return;

    if (this.owner[here] === s.i) {
      m.home = here;
      if (s.trail.length === 0 && !m.homing) {
        m.steps = 0;
        m.out = 3 + Math.floor(this.rng() * 6);
        m.along = 3 + Math.floor(this.rng() * 8);
        m.side = this.rng() < 0.5 ? 1 : 3;
      }
      m.homing = false;
      // Wander inside; leave sometimes.
      if (!safe(s.dir) || this.rng() < 0.08) s.queue = [options[Math.floor(this.rng() * options.length)]!];
      return;
    }

    // Someone else's trail right next to us: take the cut.
    for (const d of options) {
      const c = cellAt(d)!;
      const t = this.trailOf[c];
      if (t && t !== s.i) {
        s.queue = [d];
        return;
      }
    }
    m.steps++;
    if (!m.homing) {
      const len = s.trail.length;
      const threat = [...this.snakes.values()].some((o) => o.alive && o !== s && Math.abs(o.x - s.x) + Math.abs(o.y - s.y) <= Math.min(12, len / 2 + 4));
      if (threat || len > 24) m.homing = true;
      else if (m.steps === m.out || m.steps === m.out + m.along) {
        const d = (s.dir + m.side) % 4;
        if (safe(d)) s.queue = [d];
        return;
      } else if (m.steps > m.out + m.along) m.homing = true;
    }
    if (m.homing) {
      if (this.owner[m.home] !== s.i) m.home = this.nearestOwn(s) ?? m.home;
      const hx = m.home % n;
      const hy = (m.home - hx) / n;
      const dist = (d: number) => {
        const c = cellAt(d)!;
        const x = c % n;
        return Math.abs(x - hx) + Math.abs((c - x) / n - hy) - (this.owner[c] === s.i ? 100 : 0);
      };
      s.queue = [[...options].sort((a, b) => dist(a) - dist(b))[0]!];
    } else if (!safe(s.dir)) {
      s.queue = [options[0]!];
    }
  }

  private nearestOwn(s: Snake): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (let c = 0; c < this.owner.length; c++) {
      if (this.owner[c] !== s.i) continue;
      const x = c % this.side;
      const d = Math.abs(x - s.x) + Math.abs((c - x) / this.side - s.y);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }
}
