import { play } from '../sfx';
import { icon } from '../icons';
import {
  DEFAULT_TC,
  REASON_TEXT,
  TIME_CONTROLS,
  tcName,
  TOURNEY_LIMITS,
  type BoardSummary,
  type BoardView,
  type ChessLobby,
  type Color,
  type ModVerdict,
  type MyBoardView,
  type TimeControl,
  type TourneySettings,
  type TourneyView,
} from '../../../src/shared/chess';
import { applyMove, capturedPieces, castleFor, castlingOf, exposesKing, FILES, kingSquare, parseFen, premoveTargets, pseudoTargets, type Piece, type Pieces } from './chess-logic';
import { button, chips, chatToast, el, renderPlayers, settingRow, shell, type Ctx, type Shell, type View } from '../core';

// Solid glyphs for both colours (styled white or black); U+FE0E keeps them from turning into emoji.
const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const PIECE_NAME: Record<string, string> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const glyph = (t: string) => GLYPH[t]! + '\uFE0E';
/** How long a piece takes to slide to its square. */
const SLIDE_MS = 190;

type Anim = { from: string; to: string; slide: boolean; rook: [string, string] | null; captured: { sq: string; piece: Piece } | null };

function fmtClock(ms: number): string {
  const t = Math.max(0, ms);
  if (t < 10_000) return `${Math.floor(t / 1000)}.${Math.floor((t % 1000) / 100)}`;
  const s = Math.ceil(t / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function fmtIn(ms: number): string {
  if (ms <= 0) return 'now';
  const m = Math.ceil(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
  return `${Math.round(h / 24)} days`;
}

const localTime = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "YYYY-MM-DDTHH:MM" in local time, for <input type=datetime-local>. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const isMine = (b: BoardView | MyBoardView | null): b is MyBoardView => Boolean(b && 'color' in b);

/** Tap twice within 3 s to confirm. */
function confirmButton(label: string, armedLabel: string, onConfirm: () => void, className = ''): HTMLButtonElement {
  const b = button(label, () => {
    if (b.dataset.armed) return onConfirm();
    b.dataset.armed = '1';
    b.textContent = armedLabel;
    setTimeout(() => {
      delete b.dataset.armed;
      b.textContent = label;
    }, 3000);
  }, className);
  return b;
}

export function createChess(ctx: Ctx): View {
  let ui: Shell;
  let lobby: ChessLobby | null = null;
  let board: BoardView | MyBoardView | null = null;
  /** Server time when the current board arrived, mapped to our clock. */
  let boardAt = 0;
  let ticker = 0;
  let selected: string | null = null;
  let promo: { from: string; to: string; dragged: boolean } | null = null;
  let flipped = false;
  /** A move queued while it's the opponent's turn, played the moment it's ours. */
  let premove: { from: string; to: string } | null = null;
  /** Our move as shown before the server confirms it. */
  let optimistic: { ply: number; pieces: Pieces; last: [string, string] } | null = null;
  let optimisticTimer = 0;
  /** Moves to animate on the next draw. */
  let anims: Anim[] = [];
  let justEnded = false;
  let drag: { from: string; pointerId: number; x0: number; y0: number; ghost: HTMLElement | null; wasSelected: boolean; hover: string | null } | null = null;
  let gridEl: HTMLElement | null = null;
  /** Squares flashing red after a move that would leave our king open. */
  let denied: string[] = [];
  let deniedTimer = 0;
  /** The 10-seconds-left bell has rung for this stretch of low clock. */
  let rang = false;
  // Lobby choices, kept across re-renders.
  let tc: TimeControl = DEFAULT_TC;
  let color: 'random' | Color = 'random';
  let form: HTMLElement | null = null;
  let expanded = new Set<string>();
  const clockEls: { el: HTMLElement; side: Color }[] = [];

  const send = (m: { t: string } & Record<string, unknown>) => ctx.send(m);

  // ── Lobby ────────────────────────────────────────────────────────────────

  function renderLobby() {
    const l = lobby;
    if (!l) return;
    ctx.showBack(true);
    const prevScroll = ui.stage.querySelector('.chess-lobby')?.scrollTop ?? 0;
    const me = ctx.me();
    const myChallenge = l.challenges.find((c) => c.byId === me);

    const sections: Node[] = [];

    // Tournaments
    const tHead = el('div', { className: 'cl-head' }, el('h2', {}, icon('trophy', 'inline'), ' Tournaments'));
    if (l.mod && !form) tHead.append(button('+ New tournament', () => openForm(null), 'small'));
    sections.push(tHead);
    if (form) sections.push(form);
    if (l.tourneys.length === 0 && !form) {
      sections.push(el('p', { className: 'cl-empty', textContent: l.mod ? 'No tournaments yet. Create one, and players can sign up ahead of time.' : 'No tournaments scheduled. A moderator can create one.' }));
    }
    for (const t of l.tourneys) sections.push(tourneyCard(t, l));

    // Casual
    sections.push(el('div', { className: 'cl-head' }, el('h2', {}, icon('pawn', 'inline'), ' Play someone here')));
    const create = el(
      'div',
      { className: 'cl-box' },
      settingRow('Clock', chips(TIME_CONTROLS, tc, (v) => v, !myChallenge, (v) => ((tc = v), renderLobby()))),
      settingRow('You play', chips(['random', 'w', 'b'] as const, color, (v) => (v === 'random' ? 'Random' : v === 'w' ? 'White' : 'Black'), !myChallenge, (v) => ((color = v), renderLobby()))),
      myChallenge
        ? el('div', { className: 'cl-row' }, el('span', { className: 'waiting', textContent: `Waiting for someone to accept your ${myChallenge.tc} game…` }), button('Cancel', () => send({ t: 'cancelChallenge' }), 'small'))
        : button(`Create a ${tcName(tc)} challenge`, () => send({ t: 'challenge', tc, color }), 'primary'),
    );
    sections.push(create);
    const others = l.challenges.filter((c) => c.byId !== me);
    if (others.length) {
      sections.push(
        el(
          'ul',
          { className: 'cl-list' },
          ...others.map((c) =>
            el(
              'li',
              {},
              el('span', { className: 'cl-name', textContent: c.byName }),
              el('span', { className: 'cl-meta', textContent: `${tcName(c.tc)}${c.color === 'random' ? '' : ` · they play ${c.color === 'w' ? 'white' : 'black'}`}` }),
              button('Accept', () => send({ t: 'accept', id: c.id }), 'small accent'),
            ),
          ),
        ),
      );
    }
    if (l.boards.length) {
      sections.push(el('h3', { className: 'cl-sub', textContent: 'Games in this call' }), boardList(l.boards, l.mod));
    }
    sections.push(el('p', { className: 'cl-note', textContent: 'Casual wins count for the chess leaderboard (up to 5 games per pair per day). All games and leaderboards are just for fun.' }));

    const wrap = el('div', { className: 'chess-lobby' }, ...sections);
    ui.stage.replaceChildren(wrap);
    wrap.scrollTop = prevScroll;
    tick();
  }

  function boardList(boards: BoardSummary[], mod: boolean) {
    return el(
      'ul',
      { className: 'cl-list' },
      ...boards.map((b) =>
        el(
          'li',
          {},
          el('span', { className: 'cl-name', textContent: `${b.white} – ${b.black}` }),
          el('span', { className: 'cl-meta', textContent: `${b.tc} · move ${Math.max(1, b.moves)}` }),
          button(mod ? 'Watch / moderate' : 'Watch', () => send({ t: 'watch', id: b.id }), 'small'),
        ),
      ),
    );
  }

  function tourneyCard(t: TourneyView, l: ChessLobby) {
    const me = ctx.me();
    const now = ctx.now();
    const status = el('span', { className: `t-status ${t.status}` });
    const when = el('span', { className: 't-when' });
    if (t.status === 'scheduled') {
      status.textContent = 'Upcoming';
      when.append(`${localTime(t.startsAt)} · starts in `, countdown(t.startsAt, 'in'));
    } else if (t.status === 'running') {
      status.textContent = now >= t.endsAt ? 'Last games' : 'Live';
      when.append(now >= t.endsAt ? 'Finishing the last games…' : 'Ends in ', now >= t.endsAt ? '' : countdown(t.endsAt, 'clock'));
    } else {
      status.textContent = 'Finished';
      when.textContent = localTime(t.endsAt);
    }
    const playing = t.standings.find((s) => s.id === me)?.playing ?? false;
    const actions = el('div', { className: 't-actions' });
    if (t.status !== 'finished') {
      if (!t.joined) {
        const full = t.standings.length >= t.maxPlayers;
        const b = button(full ? 'Full' : t.status === 'running' ? 'Join now' : 'Join', () => send({ t: 'tjoin', id: t.id }), 'small accent');
        b.disabled = full;
        actions.append(b);
      } else if (t.status === 'scheduled') {
        actions.append(el('span', { className: 't-joined' }, icon('check', 'inline'), " You're in"), button('Leave', () => send({ t: 'tleave', id: t.id }), 'small'));
      } else if (t.paused) {
        actions.append(el('span', { className: 't-joined', textContent: 'Paused' }), button('Resume', () => send({ t: 'tpause', id: t.id, paused: false }), 'small accent'));
      } else {
        actions.append(
          playing ? el('span', { className: 't-joined', textContent: 'Playing' }) : el('span', { className: 'waiting t-waiting' }, el('span', { className: 'dots' }, el('i'), el('i'), el('i')), t.waitingForGame ? 'Next opponent when a game ends…' : 'Finding an opponent…'),
          button('Pause', () => send({ t: 'tpause', id: t.id, paused: true }), 'small'),
        );
      }
    }
    if (l.mod) {
      const mod = el('div', { className: 't-mod' });
      if (t.status !== 'finished') mod.append(button('Edit', () => openForm(t), 'small'));
      if (t.status === 'scheduled') mod.append(confirmButton('Start now', 'Tap to start', () => send({ t: 'tstart', id: t.id }), 'small'));
      mod.append(confirmButton('Remove', 'Tap to remove', () => send({ t: 'tdelete', id: t.id }), 'small danger'));
      actions.append(mod);
    }

    const all = expanded.has(t.id);
    const rows = all ? t.standings : t.standings.slice(0, 10);
    const table = rows.length
      ? el(
          'ol',
          { className: 't-standings' },
          ...rows.map((s, i) =>
            el(
              'li',
              { className: [s.id === me && 'me', !s.online && t.status === 'running' && 'away', s.paused && 'paused'].filter(Boolean).join(' ') },
              el('span', { className: 'rank', textContent: String(i + 1) }),
              el('span', { className: 'name', textContent: s.name, title: s.name }, s.fire ? icon('flame', 'inline') : '', s.playing ? el('span', { className: 'tag', textContent: 'playing' }) : ''),
              el('span', { className: 'sheet', textContent: s.sheet.join('') }),
              el('span', { className: 'score', textContent: String(s.score) }),
              l.mod && t.status !== 'finished' ? confirmButton('✕', 'Kick?', () => send({ t: 'tkick', id: t.id, user: s.id }), 'tiny') : '',
            ),
          ),
        )
      : el('p', { className: 'cl-empty', textContent: t.status === 'scheduled' ? 'Nobody has signed up yet.' : 'Nobody played.' });
    const more =
      t.standings.length > 10
        ? button(all ? 'Show top 10' : `Show all ${t.standings.length}`, () => {
            if (all) expanded.delete(t.id);
            else expanded.add(t.id);
            renderLobby();
          }, 'link')
        : null;

    return el(
      'div',
      { className: `t-card ${t.status}` },
      el('div', { className: 't-top' }, el('div', { className: 't-name', textContent: t.name }), status),
      el('div', { className: 't-info', textContent: `${tcName(t.tc)} arena · ${t.durationMin} min · ${t.standings.length}/${t.maxPlayers} players` }),
      el('div', { className: 't-info' }, when),
      actions,
      table,
      more,
      t.boards.length ? el('h3', { className: 'cl-sub', textContent: 'Top boards' }) : null,
      t.boards.length ? boardList(t.boards, l.mod) : null,
      t.status !== 'finished' ? el('p', { className: 'cl-note', textContent: 'Win 2, draw 1. Two wins in a row and you’re on fire: points double. Berserk halves your clock for +1 on a win. Stay on this screen to get paired.' }) : null,
    );
  }

  function countdown(at: number, style: 'in' | 'clock') {
    const s = el('span', { className: 'countdown' });
    s.dataset.at = String(at);
    s.dataset.style = style;
    return s;
  }

  /** Create or edit a tournament (moderators). */
  function openForm(t: TourneyView | null) {
    const running = t?.status === 'running';
    const nextQuarter = Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000;
    const state: TourneySettings = {
      name: t?.name ?? '',
      startsAt: t?.startsAt ?? nextQuarter,
      durationMin: t?.durationMin ?? 60,
      tc: t?.tc ?? DEFAULT_TC,
      maxPlayers: t?.maxPlayers ?? TOURNEY_LIMITS.maxPlayers,
    };
    const name = el('input', { className: 'field', maxLength: TOURNEY_LIMITS.nameLength, placeholder: 'Friday Night Blitz', value: state.name });
    const start = el('input', { className: 'field', type: 'datetime-local', value: toLocalInput(state.startsAt) });
    start.disabled = running;
    const max = el('input', { className: 'field', type: 'number', min: String(TOURNEY_LIMITS.minPlayers), max: String(TOURNEY_LIMITS.maxPlayers), value: String(state.maxPlayers) });
    const tcSlot = el('div');
    const durSlot = el('div');
    const drawChips = () => {
      tcSlot.replaceChildren(chips(TIME_CONTROLS, state.tc, (v) => v, !running, (v) => ((state.tc = v), drawChips())));
      durSlot.replaceChildren(chips(TOURNEY_LIMITS.durations, state.durationMin, (v) => (v < 60 ? `${v}m` : `${v / 60}h`), true, (v) => ((state.durationMin = v), drawChips())));
    };
    drawChips();
    const save = button(t ? 'Save changes' : 'Create tournament', () => {
      const startsAt = new Date(start.value).getTime();
      const settings: Partial<TourneySettings> = { name: name.value, durationMin: state.durationMin, maxPlayers: Number(max.value) };
      if (!running) {
        settings.tc = state.tc;
        settings.startsAt = startsAt;
      }
      if (t) send({ t: 'tedit', id: t.id, settings });
      else send({ t: 'tcreate', settings: settings as TourneySettings });
      closeForm();
    }, 'primary');
    form = el(
      'div',
      { className: 'cl-box t-form' },
      el('div', { className: 'settings-title', textContent: t ? `Edit “${t.name}”` : 'New arena tournament' }),
      settingRow('Name', name),
      settingRow('Starts', start),
      el('div', { className: 't-hint', textContent: `In your local time (${Intl.DateTimeFormat().resolvedOptions().timeZone}). Players see it in theirs.` }),
      settingRow('Clock', tcSlot),
      settingRow('Length', durSlot),
      settingRow('Max players', max),
      el('div', { className: 'cl-row' }, save, button('Cancel', closeForm, 'small')),
    );
    renderLobby();
    name.focus();
  }

  function closeForm() {
    form = null;
    renderLobby();
  }

  // ── Board ────────────────────────────────────────────────────────────────

  /** Move, capture and check sounds, a fanfare when a game opens, and a win/lose tune at the end. */
  function boardSound(prev: BoardView | MyBoardView | null, next: BoardView | MyBoardView | null, confirmed: boolean) {
    if (!next) return;
    if (!prev || prev.id !== next.id) {
      if (next.result === '*' && next.moves.length === 0) play('start');
      return;
    }
    if (prev.result === '*' && next.result !== '*') {
      const mine = 'color' in next ? next.color : null;
      const winner = next.result === '1-0' ? 'w' : next.result === '0-1' ? 'b' : null;
      play(!mine || !winner ? 'end' : winner === mine ? 'win' : 'lose');
      return;
    }
    if (next.moves.length > prev.moves.length) {
      // Our own move already made its sound when we played it.
      if (confirmed) return void (next.check && play('check'));
      const san = next.moves[next.moves.length - 1] ?? '';
      play(next.check ? 'check' : san.includes('x') ? 'capture' : 'move');
    }
  }

  function myColor(): Color | null {
    return isMine(board) ? board.color : null;
  }

  function bottomColor(): Color {
    const c = myColor() ?? 'w';
    return flipped ? (c === 'w' ? 'b' : 'w') : c;
  }

  /** We're a player in a game that's still on. */
  function canPlay(b = board): b is MyBoardView {
    return isMine(b) && b.result === '*' && !b.reason;
  }

  /** It's our turn and our last move isn't still on its way. */
  function myTurnNow(): boolean {
    return canPlay(board) && board.turn === board.color && !optimistic;
  }

  function shownPieces(): Pieces {
    return optimistic?.pieces ?? parseFen(board!.fen);
  }

  function legalFrom(sq: string): string[] {
    return isMine(board) ? board.legal.filter((m) => m.startsWith(sq)) : [];
  }

  /** Where the piece on `sq` can go now, or could go as a premove. */
  function targetsFor(sq: string): string[] {
    if (myTurnNow()) return legalFrom(sq).map((m) => m.slice(2, 4));
    if (canPlay(board)) return premoveTargets(shownPieces(), sq, castlingOf(board.fen));
    return [];
  }

  /** Our piece that can be picked up: movable now, or any of ours while waiting (premove). */
  function canPick(sq: string): boolean {
    if (!canPlay(board)) return false;
    if (shownPieces().get(sq)?.color !== board.color) return false;
    return myTurnNow() ? legalFrom(sq).length > 0 : true;
  }

  /** Sends a move and shows it right away; the server's board confirms it. */
  function playMove(uci: string, dragged: boolean) {
    const b = board as MyBoardView;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const res = applyMove(shownPieces(), from, to, uci[4] ?? 'q');
    send({ t: 'move', uci });
    optimistic = { ply: b.moves.length, pieces: res.pieces, last: [from, to] };
    clearTimeout(optimisticTimer);
    // If the server never confirms (it refused the move), fall back to its board.
    optimisticTimer = window.setTimeout(() => {
      optimistic = null;
      if (board) render();
    }, 4000);
    anims = [{ from, to, slide: !dragged, rook: res.rook, captured: res.captured }];
    play(res.captured ? 'capture' : 'move');
    selected = null;
    promo = null;
  }

  /** Tries from→to as a move (our turn) or a premove (theirs). True if it was taken. */
  function attempt(from: string, to: string, dragged: boolean): boolean {
    const pieces = shownPieces();
    to = castleFor(pieces, from, to) ?? to;
    if (myTurnNow()) {
      const moves = legalFrom(from).filter((m) => m.slice(2, 4) === to);
      if (!moves.length) {
        // The piece could go there, but it would leave our king to be taken.
        if (pseudoTargets(pieces, from).includes(to) && exposesKing(pieces, from, to)) {
          deny(from);
          renderBoard();
          return true;
        }
        return false;
      }
      if (moves.length > 1 || moves[0]!.length === 5) {
        promo = { from, to, dragged };
        selected = null;
        render();
        return true;
      }
      playMove(moves[0]!, dragged);
      render();
      return true;
    }
    if (canPlay(board) && premoveTargets(pieces, from, castlingOf(board.fen)).includes(to)) {
      premove = { from, to };
      selected = null;
      play('click');
      render();
      return true;
    }
    return false;
  }

  /** Plays the queued premove if it's our turn and it turned out legal; drops it otherwise. */
  function firePremove() {
    if (!premove || !canPlay(board) || board.turn !== board.color || optimistic) return;
    const p = premove;
    premove = null;
    // Pawns reaching the end become queens.
    const uci = board.legal.find((m) => m.slice(0, 4) === p.from + p.to && (m.length === 4 || m[4] === 'q'));
    if (uci) playMove(uci, false);
  }

  const squareAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('.cb .sq')?.dataset.sq ?? null;
  const cellOf = (sq: string) => gridEl?.querySelector<HTMLElement>(`[data-sq="${sq}"]`) ?? null;

  function onPress(sq: string, e: PointerEvent) {
    if (!canPlay(board) || promo) return;
    // While waiting, tapping another of our pieces picks it (dragging onto it premoves a recapture).
    const switching = !myTurnNow() && canPick(sq);
    if (selected && selected !== sq && !switching && attempt(selected, sq, false)) return;
    if (canPick(sq)) {
      const wasSelected = selected === sq;
      selected = sq;
      premove = null;
      drag = { from: sq, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, ghost: null, wasSelected, hover: null };
      window.addEventListener('pointermove', onDragMove);
      window.addEventListener('pointerup', onDragEnd);
      window.addEventListener('pointercancel', onDragEnd);
    } else {
      selected = null;
      premove = null;
      // Our piece with nowhere to go because it's shielding the king (or the king is in check).
      const pieces = shownPieces();
      if (myTurnNow() && pieces.get(sq)?.color === myColor() && pseudoTargets(pieces, sq).some((t) => exposesKing(pieces, sq, t))) deny(sq);
    }
    renderBoard();
  }

  /** Buzz, and flash the piece and its king red for a moment: that move would hang the king. */
  function deny(from: string) {
    const king = kingSquare(shownPieces(), myColor()!);
    denied = king && king !== from ? [from, king] : [from];
    play('buzz');
    navigator.vibrate?.(150);
    clearTimeout(deniedTimer);
    deniedTimer = window.setTimeout(() => {
      denied = [];
      gridEl?.querySelectorAll('.sq.denied').forEach((c) => c.classList.remove('denied'));
    }, 700);
  }

  function onDragMove(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.ghost) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 6) return;
      const cell = cellOf(d.from);
      const pc = cell?.querySelector<HTMLElement>('.pc');
      if (!cell || !pc) return;
      const size = cell.getBoundingClientRect().width;
      const g = pc.cloneNode(true) as HTMLElement;
      g.className = `${pc.className} cb-ghost`;
      g.style.fontSize = getComputedStyle(pc).fontSize;
      g.style.width = g.style.height = `${size}px`;
      document.body.append(g);
      d.ghost = g;
      cell.classList.add('lifted');
    }
    d.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -55%) scale(1.2)`;
    const over = squareAt(e.clientX, e.clientY);
    if (over !== d.hover) {
      gridEl?.querySelector('.sq.hover')?.classList.remove('hover');
      if (over && over !== d.from) cellOf(over)?.classList.add('hover');
      d.hover = over;
    }
  }

  function endDrag() {
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragEnd);
    drag?.ghost?.remove();
    drag = null;
  }

  function onDragEnd(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const dragged = Boolean(d.ghost);
    endDrag();
    const to = e.type === 'pointerup' ? squareAt(e.clientX, e.clientY) : null;
    if (to && to !== d.from && attempt(d.from, to, dragged)) return;
    // A tap on the piece that was already picked puts it down again.
    if (!dragged && to === d.from && d.wasSelected) selected = null;
    renderBoard();
  }

  /** Slides pieces into place, the rook too when castling, and fades out what was taken. */
  function runAnims() {
    const list = anims;
    anims = [];
    if (!gridEl || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const slide = (from: string, to: string) => {
      const a = cellOf(from)?.getBoundingClientRect();
      const toCell = cellOf(to);
      const pc = toCell?.querySelector<HTMLElement>('.pc');
      if (!a || !toCell || !pc) return;
      const b = toCell.getBoundingClientRect();
      pc.classList.add('moving');
      pc.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'cubic-bezier(.3,.7,.2,1)' }).onfinish = () => pc.classList.remove('moving');
    };
    for (const a of list) {
      if (a.captured) {
        const cell = cellOf(a.captured.sq);
        if (cell) {
          const ghost = el('span', { className: `pc ${a.captured.piece.color} taken`, textContent: glyph(a.captured.piece.type) });
          cell.append(ghost);
          ghost.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.4) rotate(-25deg)' }], { duration: SLIDE_MS + 120, delay: a.slide ? SLIDE_MS * 0.6 : 0, easing: 'ease-in', fill: 'backwards' }).onfinish = () => ghost.remove();
        }
      }
      if (a.slide) slide(a.from, a.to);
      if (a.rook) slide(a.rook[0], a.rook[1]);
    }
  }

  function sideBar(c: Color, caps: ReturnType<typeof capturedPieces>) {
    const b = board!;
    const s = c === 'w' ? b.white : b.black;
    const clock = el('div', { className: 'cp-clock' });
    clockEls.push({ el: clock, side: c });
    const active = b.result === '*' && !b.reason && (optimistic ? b.turn !== c : b.turn === c);
    // What this side has taken, grouped by piece, and its material lead.
    const taken = caps.takenBy[c];
    const lead = c === 'w' ? caps.diff : -caps.diff;
    const tray = el('span', { className: 'cp-caps' });
    let prev = '';
    for (const t of taken) {
      tray.append(el('span', { className: `cap ${c === 'w' ? 'b' : 'w'}${t !== prev && prev ? ' gap' : ''}`, textContent: glyph(t), title: PIECE_NAME[t]! }));
      prev = t;
    }
    if (lead > 0) tray.append(el('span', { className: 'cp-lead', textContent: `+${lead}` }));
    return el(
      'div',
      { className: `cp-bar${active ? ' active' : ''}` },
      el('span', { className: `cp-dot ${c}` }),
      el(
        'div',
        { className: 'cp-who' },
        el(
          'div',
          { className: 'cp-line' },
          el('span', { className: 'cp-name', textContent: s.name, title: s.name }),
          s.berserk ? el('span', { className: 'cp-tag', title: 'Berserk' }, icon('bolt', 'inline')) : '',
          !s.online && b.result === '*' ? el('span', { className: 'cp-tag away', textContent: 'left' }) : '',
          b.points ? el('span', { className: 'cp-tag pts', textContent: `+${b.points[c]}` }) : '',
        ),
        tray,
      ),
      clock,
    );
  }

  function renderBoard() {
    const b = board;
    if (!b) return renderLobby();
    // Keep the host from leaving to the game picker mid-board; "← Back" returns to the chess lobby first.
    ctx.showBack(false);
    clockEls.length = 0;
    const pieces = shownPieces();
    const bottom = bottomColor();
    const top: Color = bottom === 'w' ? 'b' : 'w';
    const mine = isMine(b) ? b : null;
    const preMode = canPlay(b) && !myTurnNow();
    const targets = new Set(selected ? targetsFor(selected) : []);
    const last = optimistic?.last ?? b.last;
    const kingInCheck = b.check && !optimistic ? [...pieces].find(([, p]) => p.type === 'k' && p.color === b.turn)?.[0] : undefined;

    const grid = el('div', { className: `cb${canPlay(b) ? ' live' : ''}`, role: 'grid' });
    gridEl = grid;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const file = bottom === 'w' ? f : 7 - f;
        const rank = bottom === 'w' ? 8 - r : r + 1;
        const sq = `${FILES[file]}${rank}`;
        const p = pieces.get(sq);
        const cls = ['sq', (file + rank) % 2 === 1 ? 'dark' : 'light'];
        if (last && (last[0] === sq || last[1] === sq)) cls.push('last', last[0] === sq ? 'last-from' : 'last-to');
        if (premove && (premove.from === sq || premove.to === sq)) cls.push('pre');
        if (selected === sq) cls.push('sel');
        if (targets.has(sq)) cls.push(p ? 'cap' : 'dot');
        if (preMode && targets.has(sq)) cls.push('premode');
        if (kingInCheck === sq) cls.push('check');
        if (denied.includes(sq)) cls.push('denied');
        if (p && mine && p.color === mine.color && canPick(sq)) cls.push('movable');
        if (drag?.ghost && drag.from === sq) cls.push('lifted');
        const cell = el('div', { className: cls.join(' ') });
        cell.dataset.sq = sq;
        if (p) cell.append(el('span', { className: `pc ${p.color}`, textContent: glyph(p.type), title: `${p.color === 'w' ? 'White' : 'Black'} ${PIECE_NAME[p.type]}` }));
        if (f === 0) cell.append(el('span', { className: 'coord rank', textContent: String(rank) }));
        if (r === 7) cell.append(el('span', { className: 'coord file', textContent: FILES[file]! }));
        grid.append(cell);
      }
    }
    // Tap a piece then a square, or drag it there. While it's their turn, the same sets up a premove.
    grid.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const sq = (e.target as HTMLElement).closest<HTMLElement>('.sq')?.dataset.sq;
      if (sq) onPress(sq, e);
    });
    // Right-click clears a selection or premove.
    grid.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      selected = null;
      premove = null;
      renderBoard();
    });

    const boardWrap = el('div', { className: 'cb-wrap' }, grid);
    if (promo) {
      const p = promo;
      boardWrap.append(
        el(
          'div',
          { className: 'cb-promo' },
          el('div', { className: 'cb-promo-box' }, el('span', { textContent: 'Promote to' }),
            ...(['q', 'r', 'b', 'n'] as const).map((t) =>
              button(glyph(t), () => {
                if (myTurnNow()) playMove(p.from + p.to + t, p.dragged);
                promo = null;
                render();
              }, `promo-pick ${mine?.color ?? 'w'}`),
            ),
            button('Cancel', () => ((promo = null), renderBoard()), 'small'),
          ),
        ),
      );
    }

    // Side panel: result, moves, actions.
    const over = b.result !== '*' || Boolean(b.reason);
    const side: Node[] = [];
    if (over) {
      const res = b.result === '*' ? 'Aborted' : b.result === '1/2-1/2' ? '½–½' : b.result.replace('-', '–');
      let line = b.reason ? REASON_TEXT[b.reason] : '';
      if (mine && b.result !== '*') {
        const won = (b.result === '1-0') === (mine.color === 'w');
        line = `${b.result === '1/2-1/2' ? 'Draw' : won ? 'You won!' : 'You lost'} · ${line}`;
      }
      side.push(el('div', { className: `cp-result${justEnded ? ' fresh' : ''}` }, el('div', { className: 'big', textContent: res }), el('div', { textContent: line })));
      justEnded = false;
      if (b.tourneyId && mine) side.push(el('p', { className: 'cl-note', textContent: 'Your next game starts by itself as soon as someone you haven’t just played is free, unless you pause.' }));
    } else if (b.firstMoveBy) {
      const c = el('span', { className: 'countdown' });
      c.dataset.at = String(b.firstMoveBy);
      c.dataset.style = 'secs';
      side.push(el('div', { className: 'cp-first' }, `${b.turn === 'w' ? 'White' : 'Black'} to make a first move: `, c));
    }
    if (premove && !over) {
      side.push(el('div', { className: 'cp-pre' }, el('span', { textContent: `Premove ${premove.from}→${premove.to}` }), button('Cancel', () => ((premove = null), renderBoard()), 'tiny')));
    }
    if (b.drawOffer && !over) {
      if (mine && b.drawOffer !== mine.color) {
        side.push(
          el('div', { className: 'cp-offer' }, el('span', { textContent: 'Your opponent offers a draw.' }),
            button('Accept', () => send({ t: 'draw', accept: true }), 'small accent'),
            button('Decline', () => send({ t: 'draw', accept: false }), 'small')),
        );
      } else side.push(el('div', { className: 'cp-offer', textContent: `${b.drawOffer === 'w' ? 'White' : 'Black'} offered a draw.` }));
    }
    // Numbered moves, the latest one marked.
    const moves = el('ol', { className: 'cp-moves' });
    const lastPly = b.moves.length - 1;
    const fresh = anims.length > 0;
    for (let i = 0; i < b.moves.length; i += 2) {
      const ply = (j: number, cls: string) => el('span', { className: `${cls}${j === lastPly ? ` cur${fresh ? ' new' : ''}` : ''}`, textContent: b.moves[j] ?? '' });
      moves.append(el('li', {}, el('span', { className: 'mn', textContent: `${i / 2 + 1}.` }), ply(i, 'mw'), ply(i + 1, 'mb')));
    }
    if (!b.moves.length) moves.append(el('li', { className: 'empty', textContent: 'No moves yet' }));
    side.push(moves);
    const actions = el('div', { className: 'cp-actions' });
    if (mine && !over) {
      if (mine.canBerserk) actions.append(button('⚡ Berserk', () => send({ t: 'berserk' }), 'small'));
      if (!b.drawOffer) actions.append(button('Offer draw', () => send({ t: 'draw' }), 'small'));
      actions.append(confirmButton(b.moves.length < 2 && !b.tourneyId ? 'Abort' : 'Resign', 'Tap to confirm', () => send({ t: 'resign' }), 'small danger'));
    }
    actions.append(button('Flip', () => ((flipped = !flipped), renderBoard()), 'small'));
    if (!mine || over) actions.append(button(over && mine ? '← Lobby' : '← Back', () => send({ t: 'watch', id: null }), 'small'));
    side.push(actions);
    if (lobby?.mod && !over) {
      const verdict = (v: ModVerdict, label: string) => confirmButton(label, 'Confirm?', () => send({ t: 'decide', game: b.id, verdict: v }), 'small');
      side.push(el('div', { className: 'cp-mod' }, el('div', { className: 'settings-title', textContent: 'Moderator' }), el('div', { className: 'cp-actions' }, verdict('abort', 'Abort'), verdict('1-0', 'White wins'), verdict('0-1', 'Black wins'), verdict('draw', 'Draw'))));
    }

    const caps = capturedPieces(pieces);
    ui.stage.replaceChildren(
      el(
        'div',
        { className: 'chess-play' },
        el('div', { className: 'cp-board-area' }, el('div', { className: 'cp-col' }, sideBar(top, caps), boardWrap, sideBar(bottom, caps))),
        el('div', { className: 'cp-side' }, ...side),
      ),
    );
    moves.scrollTop = moves.scrollHeight;
    moves.scrollLeft = moves.scrollWidth;
    runAnims();
    tick();
  }

  // ── Wiring ───────────────────────────────────────────────────────────────

  function render() {
    renderTop();
    if (board) renderBoard();
    else renderLobby();
  }

  function renderTop() {
    const b = board;
    if (b) {
      const mine = isMine(b);
      const over = b.result !== '*' || Boolean(b.reason);
      ui.status.textContent = over ? 'Game over' : mine ? (myTurnNow() ? 'Your move' : 'Their move') : 'Watching';
      ui.center.textContent = `${b.white.name} vs ${b.black.name}`;
    } else {
      ui.status.textContent = 'Chess';
      const live = lobby?.tourneys.find((t) => t.status === 'running');
      ui.center.textContent = live ? live.name : 'Lobby';
    }
    if (lobby) {
      const here = lobby.players.filter((p) => p.connected).length;
      ui.playersTitle.textContent = `Here · ${here}`;
      renderPlayers(
        ui.players,
        lobby.players.map((p) => ({ ...p, status: p.playing ? 'playing' : '' })),
        ctx.me(),
        false,
      );
    }
  }

  function tick() {
    const now = ctx.now();
    const b = board;
    if (b) {
      const over = b.result !== '*' || Boolean(b.reason);
      for (const { el: c, side } of clockEls) {
        const s = side === 'w' ? b.white : b.black;
        const live = b.running && !over && b.turn === side;
        const ms = live ? s.clock - (now - boardAt) : s.clock;
        c.textContent = fmtClock(ms);
        c.classList.toggle('low', ms < 20_000 && b.running);
        // Ring once when our own clock drops under 10 seconds.
        if (live && side === myColor()) {
          if (ms <= 10_000 && ms > 0 && !rang) {
            rang = true;
            play('ring');
            navigator.vibrate?.([80, 60, 80]);
            c.classList.add('ringing');
            setTimeout(() => c.classList.remove('ringing'), 1200);
          } else if (ms > 11_000) rang = false;
        }
      }
    }
    for (const c of ui.stage.querySelectorAll<HTMLElement>('.countdown')) {
      const left = Number(c.dataset.at) - now;
      c.textContent = c.dataset.style === 'secs' ? `${Math.max(0, Math.ceil(left / 1000))}s` : c.dataset.style === 'clock' ? fmtClock(left) : fmtIn(left);
    }
    // The tournament clock in the top bar.
    const live = lobby?.tourneys.find((t) => t.status === 'running' && t.joined);
    ui.timer.replaceChildren();
    if (live && live.endsAt > now) ui.timer.append(icon('trophy', 'inline'), ` ${fmtClock(live.endsAt - now)}`);
  }

  return {
    mount(root) {
      ui = shell(root, 'chess');
      ui.stage.replaceChildren(el('div', { className: 'chess-lobby' }, el('h1', { textContent: 'Joining…' })));
      ctx.setPlaying(false);
      ticker = window.setInterval(tick, 100);
    },
    unmount() {
      clearInterval(ticker);
      clearTimeout(optimisticTimer);
      clearTimeout(deniedTimer);
      endDrag();
    },
    onMessage(m) {
      switch (m.t) {
        case 'lobby': {
          lobby = m as ChessLobby;
          ctx.setClock(lobby.now);
          renderTop();
          // Don't redraw the board for lobby news; it would drop a half-made move.
          if (!board) renderLobby();
          break;
        }
        case 'board': {
          const prev = board;
          const next = m.board as BoardView | MyBoardView | null;
          let confirmed = false;
          anims = [];
          if (!next || next.id !== prev?.id) {
            selected = null;
            promo = null;
            premove = null;
            optimistic = null;
            flipped = false;
          } else {
            if (optimistic && next.moves.length > optimistic.ply) {
              confirmed = next.moves.length === optimistic.ply + 1 && next.last?.[0] === optimistic.last[0] && next.last?.[1] === optimistic.last[1];
              optimistic = null;
              clearTimeout(optimisticTimer);
            }
            // Their move (or ours from another device): slide it in.
            if (!confirmed && next.moves.length === prev.moves.length + 1 && next.last) {
              const res = applyMove(parseFen(prev.fen), next.last[0], next.last[1]);
              anims = [{ from: next.last[0], to: next.last[1], slide: true, rook: res.rook, captured: res.captured }];
            }
            if (prev.result === '*' && !prev.reason && (next.result !== '*' || next.reason)) justEnded = true;
          }
          boardSound(prev, next, confirmed);
          board = next;
          if (board) {
            ctx.setClock(board.now);
            boardAt = ctx.now();
            if (!canPlay(board)) premove = null;
            firePremove();
            if (selected && !canPick(selected)) selected = null;
          } else endDrag();
          render();
          break;
        }
        case 'chat':
          chatToast(m);
          break;
      }
    },
  };
}
