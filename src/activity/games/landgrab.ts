import {
  DEFAULT_LAND_SETTINGS,
  LAND_COUNTDOWN_MS,
  LAND_MAX_PLAYERS,
  LAND_SPEED_MS,
  landRespawnTicks,
  mapSide,
  validLandSettings,
  type LandPhase,
  type LandResult,
  type LandServerMessage,
  type LandSettings,
  type LandStateMessage,
} from '../../shared/landgrab.js';
import { log } from '../../util/log.js';
import { pick, shuffle } from '../../util/random.js';
import { BaseRoom, type Conn, type RoomContext, type Seat } from '../base.js';
import { LandEngine } from './landgrab-engine.js';

interface LandSeat extends Seat {
  /** Index on the current map, 0 when not on it. */
  idx: number;
}

const BOT_NAMES = ['Pebble', 'Mango', 'Biscuit', 'Noodle', 'Pickle', 'Waffle', 'Sprout', 'Comet', 'Button', 'Maple', 'Tofu', 'Clover'];

/** Points for the leaderboard: land share at the end, plus knockouts. */
export function landPoints(r: LandResult, side: number): number {
  return Math.round((r.cells / (side * side)) * 500) + r.kills * 5;
}

export function rankResults(results: LandResult[]): LandResult[] {
  return [...results].sort((a, b) => b.cells - a.cells || b.peak - a.peak || b.kills - a.kills || a.deaths - b.deaths);
}

/**
 * Land Grab: leave your land to draw a trail, come back to claim everything
 * inside the loop. Anyone crossing your trail knocks you out (you lose all
 * your land and respawn small). Most land when the clock runs out wins.
 * The server is the only authority; clients just replay the ticks.
 */
export class LandGrabRoom extends BaseRoom<LandSeat> {
  protected readonly minPlayers = 1;
  protected readonly maxPlayers = LAND_MAX_PLAYERS;
  private phase: LandPhase = 'lobby';
  private settings: LandSettings = { ...DEFAULT_LAND_SETTINGS };
  private engine: LandEngine | null = null;
  private endsAt: number | null = null;
  private endTick = 0;
  private loop: NodeJS.Timeout | null = null;
  private results: LandResult[] | null = null;
  private tickMs = LAND_SPEED_MS.normal;

  constructor(
    ctx: RoomContext,
    /** Fixed tick length for tests; otherwise it comes from the speed setting. */
    private readonly tickOverride: number | null = null,
    private readonly countdownMs = LAND_COUNTDOWN_MS,
    /** Shorter in tests. */
    private readonly minuteMs = 60_000,
  ) {
    super(ctx);
  }

  get idle(): boolean {
    return this.phase === 'lobby' || this.phase === 'finished';
  }

  get currentPhase(): LandPhase {
    return this.phase;
  }

  /** For tests. */
  get world(): LandEngine | null {
    return this.engine;
  }

  protected createSeat(user: { id: string; name: string }): LandSeat {
    return { ...user, score: 0, idx: 0, conns: new Set() };
  }

  protected override applySettings(raw: unknown): boolean {
    if (!validLandSettings(raw)) return false;
    this.settings = { minutes: raw.minutes, bots: raw.bots, speed: raw.speed, loot: raw.loot, chaos: raw.chaos ?? 'off' };
    return true;
  }

  protected begin(): void {
    const people = this.connected();
    this.tickMs = this.tickOverride ?? LAND_SPEED_MS[this.settings.speed];
    const engine = new LandEngine(mapSide(people.length + this.settings.bots), Math.random, {
      steal: this.settings.loot === 'killer',
      respawnTicks: landRespawnTicks(LAND_SPEED_MS[this.settings.speed]),
      chaos: this.settings.chaos === 'crazy',
      tickMs: this.tickMs,
    });
    this.engine = engine;
    this.results = null;
    for (const s of this.players.values()) s.idx = 0;
    for (const seat of people) seat.idx = engine.add(seat.name, { id: seat.id }).i;
    const names = shuffle(BOT_NAMES);
    for (let b = 0; b < this.settings.bots; b++) engine.add(`Bot ${names[b % names.length] ?? pick(BOT_NAMES)}`, { bot: true });
    this.phase = 'countdown';
    this.endsAt = Date.now() + this.countdownMs;
    this.sendSnapshot();
    this.system(`🗺️ ${people.length} player${people.length === 1 ? '' : 's'}${this.settings.bots ? ` and ${this.settings.bots} bots` : ''}. Most land after ${this.settings.minutes} minutes wins! ${{ normal: 'Normal', fast: 'Fast', super: 'Super fast' }[this.settings.speed]} speed, ${this.settings.loot === 'killer' ? 'and knocking someone out takes their land' : 'and a knocked-out player’s land is cleared'}.${this.settings.chaos === 'crazy' ? ' 💥 Crazy mode: dodge 💣 bombs, grab 🎁 gift boxes and 👻 ghosts!' : ''}`);
    this.later(this.countdownMs, () => this.play());
  }

  private play(): void {
    if (this.phase !== 'countdown' || !this.engine) return;
    this.phase = 'playing';
    const ms = this.settings.minutes * this.minuteMs;
    this.endsAt = Date.now() + ms;
    this.endTick = this.engine.tick + Math.round(ms / this.tickMs);
    this.broadcastState();
    this.loop = setInterval(() => {
      // One room's bug must never take down the process.
      try {
        this.step();
      } catch (err) {
        log.error('Land Grab tick failed', err);
        this.stopLoop();
        this.abort();
        this.system('Something went wrong. Back to the lobby.');
        this.broadcastState();
      }
    }, this.tickMs);
  }

  /** One tick. Public for tests. */
  step(): void {
    const engine = this.engine;
    if (!engine || this.phase !== 'playing') return;
    const tk = engine.step();
    this.broadcast({ t: 'tk', ...tk } satisfies LandServerMessage);
    if (engine.tick >= this.endTick) this.finish();
  }

  private stopLoop(): void {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
  }

  private finish(): void {
    const engine = this.engine!;
    this.stopLoop();
    this.clearTimers();
    this.phase = 'finished';
    this.endsAt = null;
    const all = rankResults(
      [...engine.snakes.values()].map((s) => ({ i: s.i, name: s.name, bot: s.bot, id: s.id, cells: s.active ? s.cells : 0, peak: s.peak, kills: s.kills, deaths: s.deaths })),
    );
    this.results = all;
    const people = all.filter((r) => !r.bot && r.id && this.players.has(r.id));
    for (const r of people) this.players.get(r.id!)!.score = landPoints(r, engine.side);
    const top = all[0];
    const pct = top ? ((top.cells / (engine.side * engine.side)) * 100).toFixed(1) : '0';
    this.system(top && top.cells > 0 ? `🏆 ${top.name} wins with ${pct}% of the map!` : 'Time! Nobody held any land.');
    this.broadcastState();
    const winner = top && !top.bot && top.cells > 0 ? top.id : null;
    this.reportResults(
      people.map((r) => this.players.get(r.id!)!),
      (s) => s.id === winner,
    );
  }

  protected abort(): void {
    this.stopLoop();
    this.phase = 'lobby';
    this.engine = null;
    this.endsAt = null;
    this.results = null;
    for (const s of this.players.values()) s.idx = 0;
  }

  override dispose(): void {
    this.stopLoop();
    super.dispose();
  }

  protected onDeparture(seat: LandSeat): void {
    if (!this.engine || !seat.idx) return;
    this.engine.deactivate(seat.idx);
  }

  protected override onConnect(seat: LandSeat, conn: Conn): void {
    const engine = this.engine;
    if (!engine || this.idle) return;
    if (!seat.idx) {
      // Late joiners drop straight in.
      if (engine.full) return;
      seat.idx = engine.add(seat.name, { id: seat.id }).i;
      this.broadcast({ t: 'roster', roster: engine.roster() } satisfies LandServerMessage);
    } else {
      engine.activate(seat.idx);
    }
    conn.send({ t: 'snap', roster: engine.roster(), ...engine.snapshot() } satisfies LandServerMessage);
    if (this.phase === 'countdown') {
      // No tick will carry a countdown spawn, so everyone else needs the map again.
      this.sendSnapshot(seat.id);
    }
  }

  private sendSnapshot(except?: string): void {
    if (!this.engine) return;
    this.broadcast({ t: 'snap', roster: this.engine.roster(), ...this.engine.snapshot() } satisfies LandServerMessage, except);
  }

  protected onMessage(seat: LandSeat, msg: { t: string } & Record<string, unknown>): void {
    if (msg.t !== 'turn' || !this.engine || !seat.idx || this.idle) return;
    this.engine.turn(seat.idx, msg.d as number);
  }

  protected stateFor(userId: string): LandStateMessage {
    return {
      t: 'state',
      now: Date.now(),
      phase: this.phase,
      players: this.seatViews(),
      settings: this.settings,
      endsAt: this.endsAt,
      you: this.players.get(userId)?.idx ?? 0,
      results: this.phase === 'finished' ? this.results : null,
      side: this.engine?.side ?? 0,
    };
  }
}
