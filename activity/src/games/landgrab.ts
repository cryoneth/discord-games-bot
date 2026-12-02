import { phaseSound, play } from '../sfx';
import { icon, rich } from '../icons';
import {
  BOMB_FUSE_MS,
  BOMB_RADIUS,
  Cause,
  inBlast,
  decodeRle,
  DIRS,
  LAND_OPTIONS,
  LAND_SPEED_MS,
  landRespawnTicks,
  opposite,
  type LandChaos,
  type LandEvent,
  type LandItem,
  type LandLoot,
  type LandResult,
  type LandSpeed,
  type LandRosterMessage,
  type LandSnapMessage,
  type LandStateMessage,
  type LandTickMessage,
  type RosterEntry,
} from '../../../src/shared/landgrab';
import { chips, chatToast, el, podium, renderPlayers, secondsLeft, setTimer, settingRow, shell, stageCard, startFooter, type Ctx, type Shell, type View } from '../core';

const INK = '#2b2d42';
const PAPER = '#fffdf6';
const OUTSIDE = '#e6dfca';
const FONT = "700 13px Kalam, 'Segoe Print', 'Comic Sans MS', cursive";

const SPEED_LABEL: Record<LandSpeed, string> = { normal: 'Normal', fast: 'Fast', super: 'Super fast' };
const LOOT_LABEL: Record<LandLoot, string> = { killer: 'Killer takes the land', none: 'Land is cleared' };
const CHAOS_LABEL: Record<LandChaos, string> = { off: 'Classic', crazy: '💥 Crazy' };
const GIFT = '#ff9aa5';

const KEYS: Record<string, number> = { ArrowUp: 0, KeyW: 0, ArrowRight: 1, KeyD: 1, ArrowDown: 2, KeyS: 2, ArrowLeft: 3, KeyA: 3 };

// ── Colours: one hue per map index, spread by the golden angle ─────────────

const hue = (i: number) => (i * 137.508 + 20) % 360;
const fillOf = (i: number) => `hsl(${hue(i)} 80% 74%)`;
const headOf = (i: number) => `hsl(${hue(i)} 72% 50%)`;
const trailOf = (i: number) => `hsl(${hue(i)} 78% 62%)`;

function rgbOf(i: number): [number, number, number] {
  // hsl(h, 80%, 66%) in RGB, for the minimap pixels.
  const h = hue(i) / 360;
  const s = 0.8;
  const l = 0.66;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number) => {
    t = (t + 1) % 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return Math.round(v * 255);
  };
  return [ch(h + 1 / 3), ch(h), ch(h - 1 / 3)];
}

const pct = (cells: number, side: number) => (side ? (cells / (side * side)) * 100 : 0);
const fmtPct = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));

interface Head {
  x: number;
  y: number;
  d: number;
  px: number;
  py: number;
}

export function createLandGrab(ctx: Ctx): View {
  let ui: Shell;
  let appEl: HTMLElement | null = null;
  let state: LandStateMessage | null = null;
  let ticker = 0;
  let raf = 0;

  // The client's copy of the world, replayed from snapshots and ticks.
  let side = 0;
  let owner = new Uint8Array(0);
  let counts = new Int32Array(256);
  let tick = 0;
  let lastTickAt = 0;
  const roster = new Map<number, RosterEntry>();
  let heads = new Map<number, Head>();
  const trails = new Map<number, number[]>();
  const deadUntil = new Map<number, number>();
  const kills = new Map<number, number>();
  /** Crazy mode: bombs and pickups on the map, and who is a ghost until which tick. */
  const items = new Map<number, LandItem>();
  const ghosts = new Map<number, number>();
  const isGhost = (i: number) => (ghosts.get(i) ?? 0) > tick;
  /** Kill feed lines on screen. Each is added once and faded out, never rebuilt, so nothing flickers. */
  let feed: { li: HTMLLIElement; at: number; fading: boolean }[] = [];
  let myDeath: { text: string } | null = null;
  /** Sound bookkeeping: direction already beeped this tick, leader state, last time a land-loss sound played. */
  let turnSoundDir = -1;
  let wasLeader = false;
  let leadSoundAt = 0;
  let hurtSoundAt = 0;
  let lastCount = -1;
  let camX = 0;
  let camY = 0;
  const fx = createFx();

  // Live view elements (built once per game).
  let live: HTMLElement | null = null;
  const canvas = el('canvas', { className: 'lg-canvas' });
  const g = canvas.getContext('2d')!;
  const mini = el('canvas', { className: 'lg-mini' });
  const mg = mini.getContext('2d')!;
  const miniBase = document.createElement('canvas');
  const mbg = miniBase.getContext('2d')!;
  let miniImg: ImageData | null = null;
  const hudMe = el('div', { className: 'lg-me' });
  const hudTop = el('ol', { className: 'lg-top' });
  const hudFeed = el('ul', { className: 'lg-feed' });
  const hudCenter = el('div', { className: 'lg-center' });

  const me = () => state?.you ?? 0;
  /** Milliseconds per move at this game's speed. */
  const tickMs = () => LAND_SPEED_MS[state?.settings.speed ?? 'normal'] ?? LAND_SPEED_MS.normal;
  const nameOf = (i: number) => roster.get(i)?.name ?? 'Someone';
  const isLive = () => state?.phase === 'countdown' || state?.phase === 'playing';

  // ── World updates ────────────────────────────────────────────────────────

  const RGB = Array.from({ length: 256 }, (_, i) => (i ? rgbOf(i) : ([255, 253, 246] as [number, number, number])));

  function paintMini(c: number, o: number) {
    if (!miniImg) return;
    const [r, gg, b] = RGB[o]!;
    const k = c * 4;
    miniImg.data[k] = r;
    miniImg.data[k + 1] = gg;
    miniImg.data[k + 2] = b;
    miniImg.data[k + 3] = 255;
  }

  function setCell(c: number, o: number) {
    const prev = owner[c]!;
    if (prev === o) return;
    counts[prev]!--;
    counts[o]!++;
    owner[c] = o;
    paintMini(c, o);
  }

  function onSnap(m: LandSnapMessage) {
    side = m.side;
    owner = new Uint8Array(side * side);
    decodeRle(m.owners, owner);
    counts = new Int32Array(256);
    for (const o of owner) counts[o]!++;
    roster.clear();
    for (const r of m.roster) roster.set(r.i, r);
    heads = new Map();
    trails.clear();
    deadUntil.clear();
    for (const s of m.snakes) {
      heads.set(s.i, { x: s.x, y: s.y, d: s.d, px: s.x, py: s.y });
      trails.set(s.i, s.trail);
    }
    for (const [i, at] of m.dead) deadUntil.set(i, at);
    items.clear();
    for (const it of m.items ?? []) items.set(it.id, it);
    ghosts.clear();
    for (const [i, until] of m.ghosts ?? []) ghosts.set(i, until);
    tick = m.tick;
    lastTickAt = performance.now();
    if (m.tick === 0) {
      kills.clear();
      clearFeed();
    }
    myDeath = null;
    fx.clear();
    miniBase.width = side;
    miniBase.height = side;
    miniImg = mbg.createImageData(side, side);
    for (let c = 0; c < owner.length; c++) paintMini(c, owner[c]!);
    const mine = heads.get(me());
    if (mine) {
      camX = mine.x + 0.5;
      camY = mine.y + 0.5;
    } else {
      camX = camY = side / 2;
    }
    drawMini();
  }

  function onTick(m: LandTickMessage) {
    if (!side) return;
    // Land that knocked-out players leave behind (to nobody, or to their killer), so it can animate instead of snapping.
    const victims = new Map<number, { cells: number[]; to: number }>();
    for (let k = 0; k + 2 < m.d.length; k += 3) victims.set(m.d[k]!, { cells: [], to: -1 });
    const mi = me();
    const myHead = heads.get(mi);
    const wasHome = !!myHead && owner[myHead.y * side + myHead.x] === mi;
    let gained = 0;
    let lost = 0;
    for (let k = 0; k + 1 < m.o.length; k += 2) {
      const c = m.o[k]!;
      if (mi) {
        if (m.o[k + 1] === mi) gained++;
        else if (owner[c] === mi) lost++;
      }
      const v = victims.get(owner[c]!);
      if (v) {
        if (v.to < 0) v.to = m.o[k + 1]!;
        if (m.o[k + 1] === v.to) v.cells.push(c);
      }
      setCell(c, m.o[k + 1]!);
    }
    const now = performance.now();
    for (let k = 0; k + 2 < m.d.length; k += 3) {
      const v = m.d[k]!;
      const by = m.d[k + 1]!;
      const cause = m.d[k + 2]!;
      const h = heads.get(v);
      if (h) {
        // Where the killer struck: the trail square they ran over, or the victim's head.
        let cut: [number, number] | null = null;
        if (cause === Cause.Cut)
          for (let j = 0; j + 3 < m.p.length; j += 4) if (m.p[j] === by) cut = [m.p[j + 1]!, m.p[j + 2]!];
        fx.knockout(now, side, {
          i: v,
          x: h.x,
          y: h.y,
          d: h.d,
          trail: trails.get(v) ?? [],
          land: victims.get(v)?.cells ?? [],
          heir: Math.max(0, victims.get(v)?.to ?? 0),
          cut,
          by,
          me: me(),
          cause,
        });
      }
      trails.delete(v);
      heads.delete(v);
      ghosts.delete(v);
      deadUntil.set(v, m.k + landRespawnTicks(tickMs()));
      if (by) kills.set(by, (kills.get(by) ?? 0) + 1);
      const text = knockoutText(v, by, cause);
      if (text) addFeed(text, v === me() || by === me());
      if (v === me()) myDeath = { text: deathText(by, cause) };
    }
    const next = new Map<number, Head>();
    for (let k = 0; k + 3 < m.p.length; k += 4) {
      const i = m.p[k]!;
      const x = m.p[k + 1]!;
      const y = m.p[k + 2]!;
      const prev = heads.get(i);
      next.set(i, { x, y, d: m.p[k + 3]!, px: prev ? prev.x : x, py: prev ? prev.y : y });
      if (!prev) deadUntil.delete(i);
      const c = y * side + x;
      if (owner[c] === i) trails.set(i, []);
      else {
        const t = trails.get(i) ?? [];
        if (t[t.length - 1] !== c) t.push(c);
        trails.set(i, t);
      }
    }
    heads = next;
    if (heads.has(me())) myDeath = null;
    tick = m.k;
    // A gift or ghost you grabbed has its own sound instead of the usual one.
    if (!(m.e && onEvents(m.e, now, mi))) tickSounds(m, mi, myHead, wasHome, gained, lost);
    else turnSoundDir = -1;
    lastTickAt = performance.now();
    drawMini();
  }

  /** Crazy-mode happenings: show them, and say whether you picked something up. */
  function onEvents(events: LandEvent[], now: number, mi: number): boolean {
    let mine = false;
    let bombs = 0;
    let onMe = false;
    const playing = state?.phase === 'playing';
    for (const ev of events) {
      if (ev.k === 'item') {
        items.set(ev.item.id, ev.item);
        if (ev.item.kind === 'bomb') {
          bombs++;
          if (mi && owner[ev.item.y * side + ev.item.x] === mi) onMe = true;
        } else addFeed(ev.item.kind === 'gift' ? 'A 🎁 gift box dropped in!' : 'A 👻 ghost appeared!', false);
        continue;
      }
      const it = items.get(ev.id);
      items.delete(ev.id);
      if (!it) continue;
      if (ev.k === 'boom') {
        const d = Math.hypot(it.x + 0.5 - camX, it.y + 0.5 - camY);
        fx.explode(now, it.x + 0.5, it.y + 0.5, d);
        if (playing && d < 30) play('boom');
      } else if (ev.k === 'take') {
        const ghost = it.kind === 'ghost';
        if (ghost) ghosts.set(ev.i, ev.until);
        fx.pickup(now, it.x + 0.5, it.y + 0.5, ev.i, ghost ? 'Ghost!' : 'Gift!', ev.i === mi);
        addFeed(`${ev.i === mi ? 'You' : nameOf(ev.i)} ${ghost ? (ev.i === mi ? 'are a 👻 ghost: nobody can cut your trail!' : 'is a 👻 ghost for a bit') : 'opened a 🎁 gift box'}`, ev.i === mi);
        if (ev.i === mi && playing) {
          play(ghost ? 'ghost' : 'gift');
          mine = true;
        }
      } else fx.poof(now, it.x + 0.5, it.y + 0.5);
    }
    if (bombs) {
      addFeed(onMe ? '💣 Bombs falling on your land!' : bombs > 1 ? '💣 Bombs incoming!' : '💣 Bomb incoming!', onMe);
      if (playing) play('bombDrop');
    }
    return mine;
  }

  /** One sound per tick for what happened to you, most important first. */
  function tickSounds(m: LandTickMessage, mi: number, before: Head | undefined, wasHome: boolean, gained: number, lost: number) {
    turnSoundDir = -1;
    if (!mi || state?.phase !== 'playing') return;
    let iDied = false;
    let iKilled = false;
    let others = false;
    for (let k = 0; k + 2 < m.d.length; k += 3) {
      if (m.d[k] === mi) iDied = true;
      else if (m.d[k + 1] === mi) iKilled = true;
      else others = true;
    }
    const after = heads.get(mi);
    if (iDied) play('die');
    else if (!before && after) play('respawn');
    else if (iKilled) play('ko');
    else if (gained > 0) play(gained >= 40 ? 'claimBig' : 'claim');
    else if (lost >= 3 && performance.now() - hurtSoundAt > 1200) {
      hurtSoundAt = performance.now();
      play('hurt');
    } else if (before && after && wasHome && owner[after.y * side + after.x] !== mi) play('stepOut');
    else if (others) play('pop');
    // Taking first place (not just tying), at most every few seconds so a close race doesn't chirp nonstop.
    let best = 0;
    for (const r of roster.values()) if (r.i !== mi) best = Math.max(best, counts[r.i]!);
    const leader = counts[mi]! > best;
    if (leader && !wasLeader && m.k > 20 && performance.now() - leadSoundAt > 5000) {
      leadSoundAt = performance.now();
      play('lead');
    }
    wasLeader = leader;
  }

  const FEED_MS = 4500;
  const FEED_MAX = 5;

  function addFeed(text: string, mine: boolean) {
    const li = el('li', { className: mine ? 'mine' : '' }, ...rich(text));
    hudFeed.append(li);
    feed.push({ li, at: performance.now(), fading: false });
    // Too many at once: the oldest fade out early.
    for (const f of feed.slice(0, Math.max(0, feed.length - FEED_MAX))) fadeOut(f);
  }

  function fadeOut(f: (typeof feed)[number]) {
    if (f.fading) return;
    f.fading = true;
    f.li.classList.add('gone');
    setTimeout(() => f.li.remove(), 400);
    feed = feed.filter((x) => x !== f);
  }

  function ageFeed(now: number) {
    for (const f of [...feed]) if (now - f.at > FEED_MS) fadeOut(f);
  }

  function clearFeed() {
    feed = [];
    hudFeed.replaceChildren();
  }

  function knockoutText(v: number, by: number, cause: number): string {
    const victim = nameOf(v);
    switch (cause) {
      case Cause.Cut:
        return `${nameOf(by)} cut ${victim}`;
      case Cause.Self:
        return `${victim} ran over their own trail`;
      case Cause.HeadOn:
        return by ? `${victim} crashed into ${nameOf(by)}` : `${victim} crashed`;
      case Cause.Land:
        return by ? `${nameOf(by)} took all of ${victim}’s land` : `${victim} lost all their land`;
      case Cause.Bomb:
        return `💥 ${victim} got blown up`;
      default:
        return '';
    }
  }

  function deathText(by: number, cause: number): string {
    switch (cause) {
      case Cause.Cut:
        return `${nameOf(by)} cut your trail`;
      case Cause.Self:
        return 'You ran over your own trail';
      case Cause.HeadOn:
        return by ? `You crashed into ${nameOf(by)}` : 'You crashed';
      case Cause.Land:
        return by ? `${nameOf(by)} took all your land` : 'You lost all your land';
      case Cause.Bomb:
        return 'Boom! A bomb got you';
      default:
        return 'Knocked out';
    }
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  function drawMini() {
    if (!miniImg || !side) return;
    mbg.putImageData(miniImg, 0, 0);
    const size = mini.width;
    mg.imageSmoothingEnabled = false;
    mg.clearRect(0, 0, size, size);
    mg.drawImage(miniBase, 0, 0, size, size);
    const k = size / side;
    for (const it of items.values()) {
      const cx = (it.x + 0.5) * k;
      const cy = (it.y + 0.5) * k;
      mg.beginPath();
      if (it.kind === 'bomb') {
        mg.arc(cx, cy, Math.max(3, (BOMB_RADIUS + 0.5) * k), 0, Math.PI * 2);
        mg.fillStyle = 'rgb(217 4 41 / .35)';
        mg.fill();
        mg.strokeStyle = '#d90429';
      } else {
        mg.arc(cx, cy, 3, 0, Math.PI * 2);
        mg.fillStyle = it.kind === 'gift' ? GIFT : '#fff';
        mg.fill();
        mg.strokeStyle = INK;
      }
      mg.lineWidth = 1.5;
      mg.stroke();
    }
    for (const [i, h] of heads) {
      const mine = i === me();
      mg.fillStyle = mine ? INK : headOf(i);
      const r = mine ? 4 : 2;
      mg.fillRect(h.x * k - r / 2, h.y * k - r / 2, r, r);
    }
  }

  function draw() {
    raf = requestAnimationFrame(draw);
    if (!side || !live) return;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = Math.max(10, Math.min(W, H) / 26);
    const a = state?.phase === 'playing' ? Math.min(1, (performance.now() - lastTickAt) / tickMs()) : 1;
    const at = (h: Head): [number, number] => [h.px + (h.x - h.px) * a + 0.5, h.py + (h.y - h.py) * a + 0.5];

    // Follow yourself; when out, stay where you fell. Spectators follow the leader.
    const mine = heads.get(me());
    if (mine) [camX, camY] = at(mine);
    else if (!me()) {
      const lead = [...heads.keys()].sort((x, y) => counts[y]! - counts[x]!)[0];
      const h = lead !== undefined ? heads.get(lead) : undefined;
      if (h) [camX, camY] = at(h);
    }
    const now = performance.now();
    const [sx, sy] = fx.shake(now);
    const ox = W / 2 - camX * cs + sx;
    const oy = H / 2 - camY * cs + sy;

    g.fillStyle = OUTSIDE;
    g.fillRect(0, 0, W, H);
    g.fillStyle = PAPER;
    g.fillRect(ox, oy, side * cs, side * cs);

    const x0 = Math.max(0, Math.floor(-ox / cs) - 1);
    const y0 = Math.max(0, Math.floor(-oy / cs) - 1);
    const x1 = Math.min(side - 1, Math.ceil((W - ox) / cs) + 1);
    const y1 = Math.min(side - 1, Math.ceil((H - oy) / cs) + 1);

    // Land, in runs along each row.
    for (let y = y0; y <= y1; y++) {
      let x = x0;
      while (x <= x1) {
        const o = owner[y * side + x]!;
        let e = x + 1;
        while (e <= x1 && owner[y * side + e] === o) e++;
        if (o) {
          g.fillStyle = fillOf(o);
          g.fillRect(ox + x * cs, oy + y * cs, (e - x) * cs + 0.5, cs + 0.5);
        }
        x = e;
      }
    }

    const view = { g, ox, oy, cs, side, x0, y0, x1, y1, now, owner };
    fx.drawUnder(view);

    // Trails: one whole square per cell walked. The square the head is moving into is covered by the head.
    for (const [i, t] of trails) {
      if (!heads.has(i) || t.length < 2) continue;
      const cells = new Set(t.slice(0, -1));
      // A ghost's trail is see-through: it can't be cut.
      g.globalAlpha = isGhost(i) ? 0.35 : 1;
      g.fillStyle = trailOf(i);
      for (const c of cells) {
        const x = c % side;
        const y = (c - x) / side;
        if (x < x0 || x > x1 || y < y0 || y > y1) continue;
        g.fillRect(ox + x * cs, oy + y * cs, cs + 0.5, cs + 0.5);
      }
      // A darker rim around the trail so it reads apart from land of a similar colour.
      g.beginPath();
      for (const c of cells) {
        const x = c % side;
        const y = (c - x) / side;
        if (x < x0 || x > x1 || y < y0 || y > y1) continue;
        const L = ox + x * cs;
        const T = oy + y * cs;
        if (!cells.has(c - 1) || x === 0) (g.moveTo(L, T), g.lineTo(L, T + cs));
        if (!cells.has(c + 1) || x === side - 1) (g.moveTo(L + cs, T), g.lineTo(L + cs, T + cs));
        if (!cells.has(c - side)) (g.moveTo(L, T), g.lineTo(L + cs, T));
        if (!cells.has(c + side)) (g.moveTo(L, T + cs), g.lineTo(L + cs, T + cs));
      }
      g.strokeStyle = headOf(i);
      g.lineWidth = Math.max(1.5, cs * 0.1);
      if (isGhost(i)) g.setLineDash([cs * 0.25, cs * 0.2]);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
    }

    // The grid: every cell is one square, the same size as a player.
    g.beginPath();
    const gx0 = ox + x0 * cs;
    const gx1 = ox + (x1 + 1) * cs;
    const gy0 = oy + y0 * cs;
    const gy1 = oy + (y1 + 1) * cs;
    for (let x = x0; x <= x1 + 1; x++) {
      const px = Math.round(ox + x * cs) + 0.5;
      g.moveTo(px, gy0);
      g.lineTo(px, gy1);
    }
    for (let y = y0; y <= y1 + 1; y++) {
      const py = Math.round(oy + y * cs) + 0.5;
      g.moveTo(gx0, py);
      g.lineTo(gx1, py);
    }
    g.strokeStyle = 'rgb(43 45 66 / .09)';
    g.lineWidth = 1;
    g.stroke();

    // Ink outline wherever two owners meet.
    g.beginPath();
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = owner[y * side + x]!;
        if (x < side - 1 && owner[y * side + x + 1] !== o) {
          g.moveTo(ox + (x + 1) * cs, oy + y * cs);
          g.lineTo(ox + (x + 1) * cs, oy + (y + 1) * cs);
        }
        if (y < side - 1 && owner[(y + 1) * side + x] !== o) {
          g.moveTo(ox + x * cs, oy + (y + 1) * cs);
          g.lineTo(ox + (x + 1) * cs, oy + (y + 1) * cs);
        }
      }
    }
    g.strokeStyle = 'rgb(43 45 66 / .55)';
    g.lineWidth = Math.max(1, cs * 0.09);
    g.stroke();
    // Map edge.
    g.strokeStyle = INK;
    g.lineWidth = 3;
    g.strokeRect(ox, oy, side * cs, side * cs);

    drawItems(view, a);

    // Heads, with names above.
    g.font = FONT;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    for (const [i, h] of heads) {
      const [hx, hy] = at(h);
      const px = ox + hx * cs;
      const py = oy + hy * cs;
      if (px < -cs * 4 || py < -cs * 4 || px > W + cs * 4 || py > H + cs * 4) continue;
      // Exactly one cell, so it's always clear which square you're on.
      const s = cs;
      const lw = i === me() ? 3 : 2;
      fx.drawGlow(view, i, px, py);
      // Ghosts are see-through, and flicker in their last two seconds.
      const ghostLeft = isGhost(i) ? ((ghosts.get(i)! - tick - a) * tickMs()) / 1000 : 0;
      g.globalAlpha = ghostLeft > 0 ? (ghostLeft < 2 && Math.floor(now / 120) % 2 ? 0.25 : 0.55) : 1;
      g.beginPath();
      g.roundRect(px - s / 2 + lw / 2, py - s / 2 + lw / 2, s - lw, s - lw, s * 0.16);
      g.fillStyle = headOf(i);
      g.fill();
      g.lineWidth = lw;
      g.strokeStyle = INK;
      g.stroke();
      // Eyes looking where it's going.
      const [dx, dy] = DIRS[h.d]!;
      const ex = dx * s * 0.14;
      const ey = dy * s * 0.14;
      for (const side_ of [-1, 1]) {
        const qx = px + ex + (dy ? side_ * s * 0.18 : 0);
        const qy = py + ey + (dx ? side_ * s * 0.18 : 0);
        g.beginPath();
        g.arc(qx, qy, s * 0.13, 0, Math.PI * 2);
        g.fillStyle = '#fff';
        g.fill();
        g.beginPath();
        g.arc(qx + dx * s * 0.05, qy + dy * s * 0.05, s * 0.06, 0, Math.PI * 2);
        g.fillStyle = INK;
        g.fill();
      }
      g.globalAlpha = 1;
      const label = i === me() ? 'You' : nameOf(i);
      g.lineWidth = 3;
      g.strokeStyle = PAPER;
      g.strokeText(label, px, py - s / 2 - 2);
      g.fillStyle = INK;
      g.fillText(label, px, py - s / 2 - 2);
    }
    fx.drawOver(view, W, H);
    hud();
  }

  /** Bombs falling onto their red target zones, and gift boxes and ghosts bobbing, waiting to be grabbed. */
  function drawItems(v: { g: CanvasRenderingContext2D; ox: number; oy: number; cs: number; x0: number; y0: number; x1: number; y1: number; now: number }, a: number) {
    const { ox, oy, cs, now } = v;
    const R = BOMB_RADIUS;
    for (const it of items.values()) {
      if (it.x + R < v.x0 || it.x - R > v.x1 || it.y + R < v.y0 || it.y - R > v.y1) continue;
      const cx = ox + (it.x + 0.5) * cs;
      const cy = oy + (it.y + 0.5) * cs;
      if (it.kind === 'bomb') {
        // 1 when it just appeared, 0 when it goes off.
        const f = clamp01(((it.at - tick - a) * tickMs()) / BOMB_FUSE_MS);
        const pulse = 0.5 + 0.5 * Math.sin(now / (40 + f * 160));
        g.fillStyle = `rgb(217 4 41 / ${0.14 + 0.2 * pulse * (1 - f * 0.5)})`;
        for (let y = it.y - R; y <= it.y + R; y++)
          for (let x = it.x - R; x <= it.x + R; x++)
            if (x >= 0 && y >= 0 && x < side && y < side && inBlast(it.x, it.y, x, y)) g.fillRect(ox + x * cs, oy + y * cs, cs + 0.5, cs + 0.5);
        g.beginPath();
        g.arc(cx, cy, (R + 0.5) * cs, 0, Math.PI * 2);
        g.setLineDash([cs * 0.4, cs * 0.3]);
        g.lineDashOffset = -now / 40;
        g.strokeStyle = '#d90429';
        g.lineWidth = Math.max(2, cs * 0.14);
        g.stroke();
        g.setLineDash([]);
        // Crosshair and a shadow that grows as the bomb comes down.
        g.beginPath();
        g.moveTo(cx - cs * 0.9, cy);
        g.lineTo(cx + cs * 0.9, cy);
        g.moveTo(cx, cy - cs * 0.9);
        g.lineTo(cx, cy + cs * 0.9);
        g.lineWidth = 2;
        g.stroke();
        g.beginPath();
        g.ellipse(cx, cy + cs * 0.2, cs * (0.25 + (1 - f) * 0.45), cs * (0.1 + (1 - f) * 0.18), 0, 0, Math.PI * 2);
        g.fillStyle = 'rgb(43 45 66 / .35)';
        g.fill();
        drawBomb(cx, cy - easeIn(f) * cs * 9, cs * 0.55, now);
      } else {
        const left = ((it.at - tick - a) * tickMs()) / 1000;
        if (left < 3 && Math.floor(now / 150) % 2) continue;
        const bob = Math.sin(now / 260 + it.id) * cs * 0.12;
        const glowR = cs * (0.9 + 0.25 * Math.sin(now / 200));
        g.beginPath();
        g.arc(cx, cy, glowR, 0, Math.PI * 2);
        g.fillStyle = it.kind === 'gift' ? 'rgb(255 216 77 / .45)' : 'rgb(169 189 250 / .55)';
        g.fill();
        if (it.kind === 'gift') drawGift(cx, cy + bob, cs * 0.8);
        else drawGhost(cx, cy + bob, cs * 0.85);
      }
    }
  }

  function drawBomb(x: number, y: number, r: number, now: number) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = INK;
    g.fill();
    g.beginPath();
    g.arc(x - r * 0.35, y - r * 0.35, r * 0.22, 0, Math.PI * 2);
    g.fillStyle = 'rgb(255 255 255 / .5)';
    g.fill();
    // Fuse and spark.
    g.beginPath();
    g.moveTo(x + r * 0.5, y - r * 0.75);
    g.quadraticCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.3, y - r * 1.2);
    g.strokeStyle = INK;
    g.lineWidth = Math.max(1.5, r * 0.16);
    g.stroke();
    const sp = r * (0.3 + 0.15 * Math.sin(now / 30));
    g.beginPath();
    g.arc(x + r * 1.3, y - r * 1.2, sp, 0, Math.PI * 2);
    g.fillStyle = Math.floor(now / 60) % 2 ? '#ffd84d' : '#ff8a3d';
    g.fill();
  }

  function drawGift(x: number, y: number, s: number) {
    const h = s / 2;
    g.lineWidth = 2;
    g.strokeStyle = INK;
    g.beginPath();
    g.roundRect(x - h, y - h * 0.6, s, h * 1.6, s * 0.1);
    g.fillStyle = GIFT;
    g.fill();
    g.stroke();
    g.fillStyle = '#ffd84d';
    g.fillRect(x - s * 0.1, y - h * 0.6, s * 0.2, h * 1.6);
    g.beginPath();
    g.ellipse(x - s * 0.2, y - h * 0.75, s * 0.2, s * 0.12, -0.4, 0, Math.PI * 2);
    g.ellipse(x + s * 0.2, y - h * 0.75, s * 0.2, s * 0.12, 0.4, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  function drawGhost(x: number, y: number, s: number) {
    const h = s / 2;
    g.beginPath();
    g.moveTo(x - h, y + h);
    g.lineTo(x - h, y - h * 0.1);
    g.arc(x, y - h * 0.1, h, Math.PI, 0);
    g.lineTo(x + h, y + h);
    for (let k = 1; k <= 4; k++) g.lineTo(x + h - (k * s) / 4, y + h - (k % 2 ? h * 0.3 : 0));
    g.closePath();
    g.fillStyle = '#fff';
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = INK;
    g.stroke();
    g.fillStyle = INK;
    for (const e of [-1, 1]) {
      g.beginPath();
      g.arc(x + e * h * 0.38, y - h * 0.15, s * 0.08, 0, Math.PI * 2);
      g.fill();
    }
  }

  let hudAt = 0;
  function hud() {
    const now = performance.now();
    ageFeed(now);
    if (now - hudAt < 200) return;
    hudAt = now;
    const s = state;
    if (!s) return;
    const ranked = [...roster.values()].filter((r) => counts[r.i]! > 0).sort((x, y) => counts[y.i]! - counts[x.i]!);
    const myRank = ranked.findIndex((r) => r.i === me()) + 1;
    const mine = counts[me()] ?? 0;
    const ko = kills.get(me()) ?? 0;
    hudMe.replaceChildren(
      el('span', { className: 'big', textContent: me() ? `${fmtPct(pct(mine, side))}%` : 'Watching' }),
      el('span', { className: 'small', textContent: me() ? `${myRank ? `#${myRank} of ${ranked.length}` : 'no land'} · ${ko} knockout${ko === 1 ? '' : 's'}` : '' }),
    );
    hudTop.replaceChildren(
      ...ranked.slice(0, 5).map((r) => {
        const sw = el('i', { className: 'sw' });
        sw.style.background = fillOf(r.i);
        return el('li', { className: r.i === me() ? 'me' : '' }, sw, el('span', { className: 'n', textContent: r.name }), el('span', { className: 'v', textContent: `${fmtPct(pct(counts[r.i]!, side))}%` }));
      }),
    );
    if (s.phase === 'countdown') {
      const left = secondsLeft(ctx, s.endsAt);
      // 3 is covered by the start fanfare; 2 and 1 beep, and "go" plays when play begins.
      if (left !== lastCount && lastCount !== -1 && left > 0) play('tick');
      lastCount = left;
      center('count', left > 0 ? String(left) : 'Go!', 'Swipe or use the arrow keys to steer');
    } else if (myDeath && me()) {
      const until = deadUntil.get(me());
      const ticksLeft = until !== undefined ? until - tick - (now - lastTickAt) / tickMs() : 0;
      center('ko', myDeath.text, ticksLeft > 0 ? `Back in ${Math.ceil((ticksLeft * tickMs()) / 1000)}s with a fresh patch` : 'Back in a moment…');
    } else center(null, '', '');
    renderLiveList();
  }

  // The centre card is only rebuilt when its kind changes, so its pop-in animation plays once.
  const centerBig = el('div');
  const centerTip = el('div', { className: 'tip' });
  let centerKind: string | null = null;
  function center(kind: 'count' | 'ko' | null, big: string, tip: string) {
    if (kind !== centerKind) {
      centerKind = kind;
      centerBig.className = kind ?? '';
      hudCenter.replaceChildren(centerBig, centerTip);
      hudCenter.className = kind ? `lg-center show${kind === 'ko' ? ' ko-wrap' : ''}` : 'lg-center';
    }
    if (centerBig.textContent !== big) {
      centerBig.textContent = big;
      // Each countdown number pops in again.
      if (kind === 'count') {
        centerBig.style.animation = 'none';
        void centerBig.offsetWidth;
        centerBig.style.animation = '';
      }
    }
    if (centerTip.textContent !== tip) centerTip.textContent = tip;
  }

  function renderLiveList() {
    const s = state;
    if (!s) return;
    const hostId = s.players.find((p) => p.host)?.id;
    const rows = [...roster.values()]
      .sort((x, y) => counts[y.i]! - counts[x.i]!)
      .map((r) => {
        const seat = r.id ? s.players.find((p) => p.id === r.id) : undefined;
        return {
          id: r.id ?? `bot:${r.i}`,
          name: r.name,
          connected: r.bot || (seat?.connected ?? false),
          host: r.id === hostId,
          score: `${fmtPct(pct(counts[r.i]!, side))}%`,
          status: heads.has(r.i) ? (r.bot ? 'bot' : '') : 'out',
          cls: r.i === me() ? 'guessed' : '',
        };
      });
    renderPlayers(ui.players, rows, ctx.me(), true);
  }

  // ── Controls ─────────────────────────────────────────────────────────────

  const steer = (d: number) => {
    if (!isLive() || !me()) return;
    ctx.send({ t: 'turn', d });
    const h = heads.get(me());
    // Only a real turn beeps: not the way you're already going, not a U-turn (the server ignores those).
    if (h && d !== h.d && d !== opposite(h.d) && d !== turnSoundDir) {
      turnSoundDir = d;
      play('turn');
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const d = KEYS[e.code];
    if (d === undefined || !isLive()) return;
    e.preventDefault();
    if (!e.repeat) steer(d);
  };
  // Swipes: each 18px of travel in a new direction is a turn, so one long swipe can chain turns.
  let swipe: { x: number; y: number; last: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    swipe = { x: e.clientX, y: e.clientY, last: -1 };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
    const d = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    if (d !== swipe.last) steer(d);
    swipe = { x: e.clientX, y: e.clientY, last: d };
  });
  const endSwipe = () => (swipe = null);
  canvas.addEventListener('pointerup', endSwipe);
  canvas.addEventListener('pointercancel', endSwipe);

  // ── Screens ──────────────────────────────────────────────────────────────

  function lobby(s: LandStateMessage) {
    stopLive();
    const isHost = s.players.find((p) => p.id === ctx.me())?.host ?? false;
    const connected = s.players.filter((p) => p.connected).length;
    const head: Node[] = [];
    if (s.phase === 'finished' && s.results) {
      const res = s.results;
      const top = res[0];
      const asRanked = (r: LandResult) => ({ id: r.id ?? `bot:${r.i}`, name: r.name, score: Number(fmtPct(pct(r.cells, s.side))) });
      const mine = res.find((r) => r.i === s.you);
      head.push(
        el('div', { className: 'eyebrow', textContent: 'Time’s up' }),
        el('h1', { textContent: top && top.cells > 0 ? `${top.name} wins!` : 'Nobody held any land' }),
        podium(res.map(asRanked), ctx.me(), '%'),
      );
      if (mine)
        head.push(
          el(
            'p',
            { className: 'lg-mine' },
            `You finished with ${fmtPct(pct(mine.cells, s.side))}% (best ${fmtPct(pct(mine.peak, s.side))}%), ${mine.kills} knockout${mine.kills === 1 ? '' : 's'}, knocked out ${mine.deaths} time${mine.deaths === 1 ? '' : 's'}.`,
          ),
        );
    } else {
      head.push(
        el('div', { className: 'logo' }, icon('flag')),
        el('h1', { textContent: 'Land Grab' }),
        el(
          'ol',
          { className: 'howto' },
          el('li', { textContent: 'You never stop moving. Steer with a swipe or the arrow keys.' }),
          el('li', { textContent: 'Leave your land to draw a trail, then come back: the whole loop becomes yours, even land other players held.' }),
          el('li', { textContent: 'Run over someone’s trail to knock them out. Your own trail or a head-on crash out on open ground knocks you out too. The edge of the map just stops you until you turn.' }),
          ...(s.settings.chaos === 'crazy'
            ? [el('li', {}, ...rich('💥 Crazy mode: 💣 bombs fall out of the sky, so get out of the red circles. Grab a 🎁 gift box for free land, or a 👻 ghost so nobody can cut your trail for a few seconds.'))]
            : []),
          el('li', {
            textContent:
              s.settings.loot === 'killer'
                ? 'Knocked out? Whoever got you takes all your land, and you come back small. Most land when the clock runs out wins.'
                : 'Knocked out? Your land is cleared and you come back small. Most land when the clock runs out wins.',
          }),
        ),
      );
    }
    const settings = isHost
      ? el(
          'div',
          { className: 'settings' },
          el('div', { className: 'settings-title', textContent: 'Game settings' }),
          settingRow('Length', chips(LAND_OPTIONS.minutes, s.settings.minutes as 2 | 3 | 5, (v) => `${v} min`, true, (minutes) => ctx.send({ t: 'settings', settings: { ...s.settings, minutes } }))),
          settingRow('Bots', chips(LAND_OPTIONS.bots, s.settings.bots as 0 | 3 | 6, (v) => (v ? String(v) : 'None'), true, (bots) => ctx.send({ t: 'settings', settings: { ...s.settings, bots } }))),
          settingRow('Speed', chips(LAND_OPTIONS.speed, s.settings.speed, (v) => SPEED_LABEL[v], true, (speed) => ctx.send({ t: 'settings', settings: { ...s.settings, speed } }))),
          settingRow('Knockouts', chips(LAND_OPTIONS.loot, s.settings.loot, (v) => LOOT_LABEL[v], true, (loot) => ctx.send({ t: 'settings', settings: { ...s.settings, loot } }))),
          settingRow('Mode', chips(LAND_OPTIONS.chaos, s.settings.chaos ?? 'off', (v) => CHAOS_LABEL[v], true, (chaos) => ctx.send({ t: 'settings', settings: { ...s.settings, chaos } }))),
        )
      : el(
          'div',
          { className: 'settings summary' },
          el('span', { className: 'label', textContent: 'Game' }),
          el('span', {
            textContent: `${s.settings.minutes} min · ${s.settings.bots ? `${s.settings.bots} bots` : 'no bots'} · ${SPEED_LABEL[s.settings.speed]} · ${s.settings.loot === 'killer' ? 'killer takes the land' : 'land is cleared'}${s.settings.chaos === 'crazy' ? ' · crazy mode' : ''}`,
          }),
        );
    stageCard(
      ui.stage,
      ...head,
      settings,
      startFooter({
        isHost,
        connected,
        min: 1,
        hostName: s.players.find((p) => p.host)?.name,
        label: s.phase === 'finished' ? 'Play again' : `Start · ${connected} player${connected === 1 ? '' : 's'}`,
        onStart: () => ctx.send({ t: 'start' }),
      }),
    );
    renderPlayers(
      ui.players,
      s.players.map((p) => ({ ...p, score: p.score ? String(p.score) : '' })),
      ctx.me(),
      s.phase === 'finished',
    );
  }

  function startLive() {
    if (!live) {
      mini.width = mini.height = 220;
      live = el('div', { className: 'lg-wrap' }, canvas, el('div', { className: 'lg-hud' }, hudMe, hudTop, hudFeed, hudCenter), mini);
      ui.stage.replaceChildren(live);
      drawMini();
    }
    if (!raf) raf = requestAnimationFrame(draw);
  }

  function stopLive() {
    cancelAnimationFrame(raf);
    raf = 0;
    live = null;
  }

  function render() {
    const s = state;
    if (!s) return;
    const active = isLive();
    ctx.setPlaying(active);
    appEl?.classList.toggle('live', active);
    ui.status.textContent = s.phase === 'countdown' ? 'Get ready' : s.phase === 'playing' ? 'Land Grab' : s.phase === 'finished' ? 'Final' : 'Lobby';
    ui.playersTitle.textContent = active ? 'Land' : `Players · ${s.players.filter((p) => p.connected).length}`;
    if (active) startLive();
    else lobby(s);
    tickTimer();
  }

  function tickTimer() {
    const s = state;
    if (!s) return;
    setTimer(ui.timer, s.phase === 'playing' && s.endsAt ? secondsLeft(ctx, s.endsAt) : null, 10);
    ui.center.textContent = s.phase === 'playing' && me() ? `${fmtPct(pct(counts[me()] ?? 0, side))}%` : '';
  }

  return {
    mount(root) {
      ui = shell(root, 'land');
      appEl = root.querySelector('.app');
      stageCard(ui.stage, el('h1', { textContent: 'Joining…' }));
      ticker = window.setInterval(tickTimer, 250);
      window.addEventListener('keydown', onKey);
    },
    unmount() {
      clearInterval(ticker);
      stopLive();
      window.removeEventListener('keydown', onKey);
    },
    onMessage(m) {
      switch (m.t) {
        case 'state': {
          const prev = state?.phase;
          state = m as LandStateMessage;
          ctx.setClock(state.now);
          const best = Math.max(0, ...(state.results ?? []).map((r) => r.cells));
          if (state.phase !== 'countdown') lastCount = -1;
          if (state.phase === 'countdown') wasLeader = false;
          if (prev === 'countdown' && state.phase === 'playing') play('go');
          else phaseSound(prev, state.phase, state.phase === 'finished' && best > 0 && state.results?.some((r) => r.id === ctx.me() && r.cells === best) ? true : undefined);
          render();
          break;
        }
        case 'snap':
          onSnap(m as LandSnapMessage);
          break;
        case 'tk':
          onTick(m as LandTickMessage);
          break;
        case 'roster':
          for (const r of (m as unknown as LandRosterMessage).roster) roster.set(r.i, r);
          break;
        case 'chat':
          chatToast(m);
          break;
      }
    },
  };
}

// ── Knockout effects ───────────────────────────────────────────────────────

interface FxView {
  g: CanvasRenderingContext2D;
  ox: number;
  oy: number;
  cs: number;
  side: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  now: number;
  owner: Uint8Array;
}

interface Knockout {
  i: number;
  x: number;
  y: number;
  d: number;
  trail: number[];
  /** Cells the player held, now empty or the killer's. */
  land: number[];
  /** Who got the land: 0 when it went back to nobody. */
  heir: number;
  /** Trail square the killer ran over, for cuts. */
  cut: [number, number] | null;
  by: number;
  me: number;
  cause: number;
}

const easeOut = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);
const easeIn = (t: number) => t * t;
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

/**
 * What happens on screen when someone is knocked out: their head bursts into confetti
 * with a shockwave, the trail shatters outward from where it was cut, the land they held
 * crumbles away square by square from where they fell, and the killer gets a "KO!".
 * All positions are in map cells, so everything moves with the camera.
 */
function createFx() {
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LAND_MS = 520;
  const SHARD_MS = 380;
  const GHOST_MS = 560;
  const RING_MS = 560;
  const POP_MS = 1300;
  const GLOW_MS = 600;
  const GRAVITY = 7;
  const BLAST_MS = 650;

  let crumbles: { i: number; to: number; cells: number[]; delays: Float32Array; at: number; end: number }[] = [];
  let shards: { i: number; cells: number[]; delays: Float32Array; at: number; end: number }[] = [];
  let ghosts: { i: number; x: number; y: number; d: number; at: number }[] = [];
  let rings: { x: number; y: number; at: number; color: string; size: number; width: number }[] = [];
  let parts: { x: number; y: number; vx: number; vy: number; rot: number; vr: number; size: number; color: string; at: number; life: number }[] = [];
  let pops: { x: number; y: number; text: string; color: string; at: number; big: boolean }[] = [];
  const glow = new Map<number, number>();
  let shakeAt = 0;
  let shakeAmp = 0;
  let shakeMs = 0;
  let flashAt = -1e9;
  let blasts: { x: number; y: number; at: number }[] = [];

  function burst(x: number, y: number, at: number, n: number, colors: string[], speed: number, delay = 0) {
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.6;
      const v = speed * (0.45 + Math.random() * 0.75);
      parts.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - speed * 0.35,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 14,
        size: 0.16 + Math.random() * 0.26,
        color: colors[k % colors.length]!,
        at: at + delay,
        life: 650 + Math.random() * 500,
      });
    }
  }

  function knockout(now: number, side: number, k: Knockout) {
    const hx = k.x + 0.5;
    const hy = k.y + 0.5;
    ghosts.push({ i: k.i, x: hx, y: hy, d: k.d, at: now });
    rings.push({ x: hx, y: hy, at: now, color: headOf(k.i), size: 3.4, width: 0.4 });
    rings.push({ x: hx, y: hy, at: now + 90, color: INK, size: 2.4, width: 0.12 });
    burst(hx, hy, now, 26, [headOf(k.i), fillOf(k.i), trailOf(k.i), INK, '#fff'], 8);

    // The trail breaks apart starting from where it was cut (or from the head).
    if (k.trail.length) {
      const cutCell = k.cut ? k.cut[1] * side + k.cut[0] : -1;
      let from = k.trail.indexOf(cutCell);
      if (from < 0) from = k.trail.length - 1;
      const delays = new Float32Array(k.trail.length);
      let end = 0;
      k.trail.forEach((c, j) => {
        delays[j] = Math.min(420, Math.abs(j - from) * 26);
        end = Math.max(end, delays[j]!);
        // A few flecks fly off the broken trail.
        if (j % 2 === 0 && j < 60) burst((c % side) + 0.5, Math.floor(c / side) + 0.5, now, 2, [trailOf(k.i), headOf(k.i)], 3, delays[j]!);
      });
      shards.push({ i: k.i, cells: k.trail, delays, at: now, end: end + SHARD_MS });
    }
    if (k.cut) {
      const [cx, cy] = [k.cut[0] + 0.5, k.cut[1] + 0.5];
      rings.push({ x: cx, y: cy, at: now, color: headOf(k.by), size: 2, width: 0.25 });
      burst(cx, cy, now, 10, ['#fff', headOf(k.by), INK], 6);
    }

    // The land crumbles away in a ripple from where they fell, or flips to the killer's colour
    // square by square, spreading out from where the killer struck.
    if (k.land.length) {
      const delays = new Float32Array(k.land.length);
      const [fx, fy] = k.heir && k.cut ? [k.cut[0] + 0.5, k.cut[1] + 0.5] : [hx, hy];
      let end = 0;
      k.land.forEach((c, j) => {
        const dx = (c % side) + 0.5 - fx;
        const dy = Math.floor(c / side) + 0.5 - fy;
        delays[j] = Math.min(900, Math.sqrt(dx * dx + dy * dy) * 28 + Math.random() * 60);
        end = Math.max(end, delays[j]!);
      });
      crumbles.push({ i: k.i, to: k.heir, cells: k.land, delays, at: now, end: end + LAND_MS });
    }

    if (k.by) {
      const text = k.by === k.me ? '+1 KO' : k.cause === Cause.Land ? 'Wiped out!' : 'KO!';
      pops.push({ x: hx, y: hy - 1.2, text, color: headOf(k.by), at: now, big: k.by === k.me });
      glow.set(k.by, now);
    } else if (k.cause === Cause.Bomb) pops.push({ x: hx, y: hy - 1.2, text: 'Boom!', color: '#ff8a3d', at: now, big: k.i === k.me });
    else if (k.cause === Cause.Self) pops.push({ x: hx, y: hy - 1.2, text: 'Oops!', color: headOf(k.i), at: now, big: k.i === k.me });
    if (k.i === k.me) {
      flashAt = now;
      shake(now, 11, 520);
    } else if (k.by === k.me) shake(now, 5, 300);
  }

  /** A bomb goes off: a fireball over the blast zone, a shockwave and flying debris. The closer to you, the harder the shake. */
  function explode(now: number, x: number, y: number, dist: number) {
    blasts.push({ x, y, at: now });
    rings.push({ x, y, at: now, color: '#ff8a3d', size: BOMB_RADIUS + 2, width: 0.6 });
    rings.push({ x, y, at: now + 80, color: INK, size: BOMB_RADIUS + 1, width: 0.18 });
    burst(x, y, now, 40, ['#ff8a3d', '#ffd84d', '#d90429', INK, '#fff'], 14);
    if (dist < 14) shake(now, 10, 500);
    else if (dist < 30) shake(now, 4, 300);
  }

  /** Someone grabbed a gift box or ghost. */
  function pickup(now: number, x: number, y: number, i: number, text: string, mine: boolean) {
    rings.push({ x, y, at: now, color: headOf(i), size: 3, width: 0.3 });
    burst(x, y, now, 18, ['#ffd84d', GIFT, '#fff', headOf(i)], 7);
    pops.push({ x, y: y - 1.2, text, color: text === 'Ghost!' ? '#fff' : '#ffd84d', at: now, big: mine });
  }

  /** A pickup nobody grabbed in time. */
  function poof(now: number, x: number, y: number) {
    burst(x, y, now, 10, ['#fff', '#ece5d3'], 3);
  }

  function shake(now: number, amp: number, ms: number) {
    if (reduceMotion) return;
    shakeAt = now;
    shakeAmp = amp;
    shakeMs = ms;
  }

  function shakeOffset(now: number): [number, number] {
    const t = (now - shakeAt) / shakeMs;
    if (!shakeMs || t >= 1) return [0, 0];
    const a = shakeAmp * (1 - t) * (1 - t);
    return [Math.sin(now * 0.091) * a, Math.cos(now * 0.117) * a];
  }

  const visible = (v: FxView, c: number) => {
    const x = c % v.side;
    const y = (c - x) / v.side;
    return x >= v.x0 && x <= v.x1 && y >= v.y0 && y <= v.y1;
  };

  /** Under trails and heads: crumbling land and shattering trails. */
  function drawUnder(v: FxView) {
    const { g, ox, oy, cs, now, side } = v;
    crumbles = crumbles.filter((f) => now - f.at < f.end);
    shards = shards.filter((f) => now - f.at < f.end);
    for (const f of crumbles) {
      const color = fillOf(f.i);
      const rim = headOf(f.i);
      const shine = f.to ? headOf(f.to) : '';
      f.cells.forEach((c, j) => {
        if (v.owner[c] !== f.to || !visible(v, c)) return;
        const t = (now - f.at - f.delays[j]!) / LAND_MS;
        if (t >= 1) return;
        const x = c % side;
        const y = (c - x) / side;
        if (t <= 0) {
          g.fillStyle = color;
          g.fillRect(ox + x * cs, oy + y * cs, cs + 0.5, cs + 0.5);
          return;
        }
        if (f.to) {
          // Taken over: the square flips like a card, old colour squeezing away, then a flash
          // of the killer's colour opening up over their new land.
          const cx = ox + (x + 0.5) * cs;
          const lift = cs * Math.sin(t * Math.PI) * 0.12;
          if (t < 0.5) {
            const w = cs * (1 - easeIn(t * 2));
            g.fillStyle = t < 0.12 ? rim : color;
            g.fillRect(cx - w / 2, oy + y * cs - lift, w, cs + 0.5);
          } else {
            const w = cs * easeOut((t - 0.5) * 2);
            g.globalAlpha = 0.85 * (1 - (t - 0.5) * 2);
            g.fillStyle = shine;
            g.fillRect(cx - w / 2, oy + y * cs - lift, w, cs + 0.5);
            g.globalAlpha = 1;
          }
          return;
        }
        // Each square lifts a little, flashes its rim colour, then shrinks and drops away.
        const e = easeIn(t);
        const size = cs * (1 - e) * (t < 0.15 ? 1 + t : 1.15 - t * 0.15);
        const dy = cs * (t < 0.2 ? -t * 0.6 : -0.12 + e * 0.6);
        g.globalAlpha = 1 - e * 0.7;
        g.fillStyle = t < 0.18 ? rim : color;
        g.fillRect(ox + (x + 0.5) * cs - size / 2, oy + (y + 0.5) * cs - size / 2 + dy, size, size);
      });
      g.globalAlpha = 1;
    }
    for (const f of shards) {
      f.cells.forEach((c, j) => {
        if (!visible(v, c)) return;
        const t = (now - f.at - f.delays[j]!) / SHARD_MS;
        if (t >= 1) return;
        const x = c % side;
        const y = (c - x) / side;
        const scale = t <= 0 ? 1 : t < 0.25 ? 1 + t * 1.4 : 1.35 * (1 - easeIn((t - 0.25) / 0.75));
        const size = cs * scale;
        g.globalAlpha = t <= 0 ? 1 : 1 - clamp01((t - 0.4) / 0.6);
        g.fillStyle = t > 0 && t < 0.25 ? '#fff' : trailOf(f.i);
        g.fillRect(ox + (x + 0.5) * cs - size / 2, oy + (y + 0.5) * cs - size / 2, size, size);
        if (t > 0 && t < 0.25) {
          g.strokeStyle = headOf(f.i);
          g.lineWidth = Math.max(1.5, cs * 0.1);
          g.strokeRect(ox + (x + 0.5) * cs - size / 2, oy + (y + 0.5) * cs - size / 2, size, size);
        }
      });
      g.globalAlpha = 1;
    }
  }

  /** A bright ring around a head that just knocked someone out. */
  function drawGlow(v: FxView, i: number, px: number, py: number) {
    const at = glow.get(i);
    if (at === undefined) return;
    const t = (v.now - at) / GLOW_MS;
    if (t >= 1) {
      glow.delete(i);
      return;
    }
    const { g, cs } = v;
    g.beginPath();
    g.arc(px, py, cs * (0.6 + easeOut(t) * 0.9), 0, Math.PI * 2);
    g.strokeStyle = headOf(i);
    g.globalAlpha = 1 - t;
    g.lineWidth = Math.max(2, cs * 0.22 * (1 - t));
    g.stroke();
    g.globalAlpha = 1;
  }

  /** Over everything: the bursting head, shockwaves, confetti, "KO!" and the red flash when you're out. */
  function drawOver(v: FxView, W: number, H: number) {
    const { g, ox, oy, cs, now } = v;
    blasts = blasts.filter((b) => now - b.at < BLAST_MS);
    for (const b of blasts) {
      const t = (now - b.at) / BLAST_MS;
      const r = cs * (BOMB_RADIUS + 0.5) * (0.3 + easeOut(Math.min(1, t * 3)) * 0.7);
      const grad = g.createRadialGradient(ox + b.x * cs, oy + b.y * cs, 0, ox + b.x * cs, oy + b.y * cs, r);
      grad.addColorStop(0, t < 0.15 ? '#fff' : '#ffd84d');
      grad.addColorStop(0.5, '#ff8a3d');
      grad.addColorStop(1, 'rgb(217 4 41 / 0)');
      g.globalAlpha = 1 - easeIn(t);
      g.fillStyle = grad;
      g.beginPath();
      g.arc(ox + b.x * cs, oy + b.y * cs, r, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
    ghosts = ghosts.filter((h) => now - h.at < GHOST_MS);
    for (const h of ghosts) {
      const t = (now - h.at) / GHOST_MS;
      // Swell and flash white, then spin away to nothing.
      const scale = t < 0.2 ? 1 + easeOut(t / 0.2) * 0.35 : 1.35 * (1 - easeIn((t - 0.2) / 0.8));
      const s = cs * scale;
      const px = ox + h.x * cs;
      const py = oy + h.y * cs;
      g.save();
      g.translate(px, py);
      g.rotate(t < 0.2 ? 0 : easeIn((t - 0.2) / 0.8) * 1.4);
      g.beginPath();
      g.roundRect(-s / 2, -s / 2, s, s, s * 0.16);
      g.fillStyle = t < 0.12 ? '#fff' : headOf(h.i);
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = INK;
      g.stroke();
      // Knocked-out eyes: little crosses.
      g.strokeStyle = INK;
      g.lineWidth = Math.max(1.5, s * 0.08);
      g.beginPath();
      for (const e of [-1, 1]) {
        const ex = e * s * 0.2;
        const ey = -s * 0.04;
        const r = s * 0.1;
        g.moveTo(ex - r, ey - r);
        g.lineTo(ex + r, ey + r);
        g.moveTo(ex + r, ey - r);
        g.lineTo(ex - r, ey + r);
      }
      g.stroke();
      g.restore();
    }

    rings = rings.filter((r) => now - r.at < RING_MS);
    for (const r of rings) {
      const t = (now - r.at) / RING_MS;
      if (t < 0) continue;
      const e = easeOut(t);
      g.beginPath();
      g.arc(ox + r.x * cs, oy + r.y * cs, cs * (0.4 + e * r.size), 0, Math.PI * 2);
      g.strokeStyle = r.color;
      g.globalAlpha = 1 - t;
      g.lineWidth = Math.max(1, cs * r.width * (1 - t));
      g.stroke();
    }
    g.globalAlpha = 1;

    parts = parts.filter((p) => now - p.at < p.life);
    for (const p of parts) {
      const t = (now - p.at) / 1000;
      if (t < 0) continue;
      const x = p.x + p.vx * t * (1 - t * 0.4);
      const y = p.y + p.vy * t + 0.5 * GRAVITY * t * t;
      const left = 1 - (now - p.at) / p.life;
      const s = cs * p.size * (0.4 + left * 0.6);
      g.save();
      g.translate(ox + x * cs, oy + y * cs);
      g.rotate(p.rot + p.vr * t);
      g.globalAlpha = Math.min(1, left * 2.5);
      g.fillStyle = p.color;
      g.fillRect(-s / 2, -s / 2, s, s);
      if (p.color === '#fff') {
        g.strokeStyle = INK;
        g.lineWidth = 1;
        g.strokeRect(-s / 2, -s / 2, s, s);
      }
      g.restore();
    }
    g.globalAlpha = 1;

    pops = pops.filter((p) => now - p.at < POP_MS);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const p of pops) {
      const t = (now - p.at) / POP_MS;
      const pop = t < 0.14 ? easeOut(t / 0.14) * 1.25 : t < 0.24 ? 1.25 - ((t - 0.14) / 0.1) * 0.25 : 1;
      const px = ox + p.x * cs;
      const py = oy + (p.y - easeOut(t) * 1.6) * cs;
      const size = Math.round((p.big ? 26 : 19) * pop);
      if (size < 1) continue;
      g.font = `700 ${size}px Kalam, 'Segoe Print', 'Comic Sans MS', cursive`;
      g.globalAlpha = t > 0.75 ? 1 - (t - 0.75) / 0.25 : 1;
      g.lineJoin = 'round';
      g.lineWidth = 5;
      g.strokeStyle = INK;
      g.strokeText(p.text, px, py);
      g.fillStyle = p.color;
      g.fillText(p.text, px, py);
      g.lineWidth = 1;
    }
    g.globalAlpha = 1;
    g.font = FONT;

    // You were knocked out: the edges of the screen flash red.
    const f = (now - flashAt) / 750;
    if (f >= 0 && f < 1) {
      const grad = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.75);
      grad.addColorStop(0, 'rgb(217 4 41 / 0)');
      grad.addColorStop(1, `rgb(217 4 41 / ${0.5 * (1 - f)})`);
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
    }
  }

  function clear() {
    crumbles = [];
    shards = [];
    ghosts = [];
    rings = [];
    parts = [];
    pops = [];
    blasts = [];
    glow.clear();
    shakeMs = 0;
    flashAt = -1e9;
  }

  return { knockout, explode, pickup, poof, shake: shakeOffset, drawUnder, drawGlow, drawOver, clear };
}
