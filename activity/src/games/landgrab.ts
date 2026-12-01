import { icon } from '../icons';
import { MAX_CHAT_LENGTH } from '../../../src/shared/protocol';
import {
  Cause,
  decodeRle,
  DIRS,
  LAND_OPTIONS,
  LAND_RESPAWN_TICKS,
  LAND_TICK_MS,
  type LandResult,
  type LandRosterMessage,
  type LandSnapMessage,
  type LandStateMessage,
  type LandTickMessage,
  type RosterEntry,
} from '../../../src/shared/landgrab';
import { chips, el, podium, renderPlayers, secondsLeft, setTimer, settingRow, shell, stageCard, startFooter, type Ctx, type Shell, type View } from '../core';

const INK = '#2b2d42';
const PAPER = '#fffdf6';
const OUTSIDE = '#e6dfca';
const FONT = "700 13px Kalam, 'Segoe Print', 'Comic Sans MS', cursive";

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
  /** Kill feed lines on screen. Each is added once and faded out, never rebuilt, so nothing flickers. */
  let feed: { li: HTMLLIElement; at: number; fading: boolean }[] = [];
  let myDeath: { text: string } | null = null;
  let camX = 0;
  let camY = 0;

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
    tick = m.tick;
    lastTickAt = performance.now();
    if (m.tick === 0) {
      kills.clear();
      clearFeed();
    }
    myDeath = null;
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
    for (let k = 0; k + 1 < m.o.length; k += 2) setCell(m.o[k]!, m.o[k + 1]!);
    for (let k = 0; k + 2 < m.d.length; k += 3) {
      const v = m.d[k]!;
      const by = m.d[k + 1]!;
      const cause = m.d[k + 2]!;
      trails.delete(v);
      heads.delete(v);
      deadUntil.set(v, m.k + LAND_RESPAWN_TICKS);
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
    lastTickAt = performance.now();
    drawMini();
  }

  const FEED_MS = 4500;
  const FEED_MAX = 5;

  function addFeed(text: string, mine: boolean) {
    const li = el('li', { className: mine ? 'mine' : '', textContent: text });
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
    const a = state?.phase === 'playing' ? Math.min(1, (performance.now() - lastTickAt) / LAND_TICK_MS) : 1;
    const at = (h: Head): [number, number] => [h.px + (h.x - h.px) * a + 0.5, h.py + (h.y - h.py) * a + 0.5];

    // Follow yourself; when out, stay where you fell. Spectators follow the leader.
    const mine = heads.get(me());
    if (mine) [camX, camY] = at(mine);
    else if (!me()) {
      const lead = [...heads.keys()].sort((x, y) => counts[y]! - counts[x]!)[0];
      const h = lead !== undefined ? heads.get(lead) : undefined;
      if (h) [camX, camY] = at(h);
    }
    const ox = W / 2 - camX * cs;
    const oy = H / 2 - camY * cs;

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

    // Trails: one whole square per cell walked. The square the head is moving into is covered by the head.
    for (const [i, t] of trails) {
      if (!heads.has(i) || t.length < 2) continue;
      const cells = new Set(t.slice(0, -1));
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
      g.stroke();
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
      const label = i === me() ? 'You' : nameOf(i);
      g.lineWidth = 3;
      g.strokeStyle = PAPER;
      g.strokeText(label, px, py - s / 2 - 2);
      g.fillStyle = INK;
      g.fillText(label, px, py - s / 2 - 2);
    }
    hud();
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
      hudCenter.replaceChildren(el('div', { className: 'count', textContent: left > 0 ? String(left) : 'Go!' }), el('div', { className: 'tip', textContent: 'Swipe or use the arrow keys to steer' }));
      hudCenter.className = 'lg-center show';
    } else if (myDeath && me()) {
      const until = deadUntil.get(me());
      const ticksLeft = until !== undefined ? until - tick - (now - lastTickAt) / LAND_TICK_MS : 0;
      hudCenter.replaceChildren(el('div', { className: 'ko', textContent: myDeath.text }), el('div', { className: 'tip', textContent: ticksLeft > 0 ? `Back in ${Math.ceil((ticksLeft * LAND_TICK_MS) / 1000)}s with a fresh patch` : 'Back in a moment…' }));
      hudCenter.className = 'lg-center show ko-wrap';
    } else hudCenter.className = 'lg-center';
    renderLiveList();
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
    if (isLive() && me()) ctx.send({ t: 'turn', d });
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
          el('li', { textContent: 'Knocked out? You lose your land and come back small. Most land when the clock runs out wins.' }),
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
        )
      : el('div', { className: 'settings summary' }, el('span', { className: 'label', textContent: 'Game' }), el('span', { textContent: `${s.settings.minutes} min · ${s.settings.bots ? `${s.settings.bots} bots` : 'no bots'}` }));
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
      ctx.menuButton(),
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
      ui = shell(root, 'Chat', (text) => ctx.send({ t: 'chat', text: text.slice(0, MAX_CHAT_LENGTH) }), 'land');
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
        case 'state':
          state = m as LandStateMessage;
          ctx.setClock(state.now);
          render();
          break;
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
          ui.chat.add(m.kind, m.text, m.name);
          break;
      }
    },
  };
}
