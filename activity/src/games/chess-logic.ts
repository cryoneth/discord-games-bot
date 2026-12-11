/**
 * Board helpers for the chess Activity: no DOM, so they can be unit-tested.
 * The server stays the judge of legality; these only drive what the board shows
 * (optimistic moves, animations, captured pieces, premove targets).
 */
import type { Color } from '../../../src/shared/chess';

export type Piece = { type: string; color: Color };
export type Pieces = Map<string, Piece>;

export const FILES = 'abcdefgh';
const START: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
/** Order captured pieces are listed in. */
const ORDER = 'qrbnp';

const sqName = (f: number, r: number) => `${FILES[f]}${r}`;
const fileOf = (sq: string) => FILES.indexOf(sq[0]!);
const rankOf = (sq: string) => Number(sq[1]);
const onBoard = (f: number, r: number) => f >= 0 && f < 8 && r >= 1 && r <= 8;

/** Piece placement from the first field of a FEN. */
export function parseFen(fen: string): Pieces {
  const out: Pieces = new Map();
  const rows = fen.split(' ')[0]!.split('/');
  rows.forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else {
        out.set(sqName(f, 8 - r), { type: ch.toLowerCase(), color: ch === ch.toUpperCase() ? 'w' : 'b' });
        f++;
      }
    }
  });
  return out;
}

/** Castling rights field of a FEN ("KQkq", "-"). */
export const castlingOf = (fen: string) => fen.split(' ')[2] ?? '-';

export interface Applied {
  pieces: Pieces;
  /** The piece taken and the square it stood on (differs from `to` for en passant). */
  captured: { sq: string; piece: Piece } | null;
  /** Rook hop when castling. */
  rook: [string, string] | null;
}

/** Plays from→to on a copy of the board, handling castling, en passant and promotion. */
export function applyMove(pieces: Pieces, from: string, to: string, promo = 'q'): Applied {
  const next: Pieces = new Map(pieces);
  const p = next.get(from);
  if (!p) return { pieces: next, captured: null, rook: null };
  let captured: Applied['captured'] = null;
  let rook: Applied['rook'] = null;
  const target = next.get(to);
  if (target && target.color !== p.color) captured = { sq: to, piece: target };
  const df = fileOf(to) - fileOf(from);
  if (p.type === 'k' && Math.abs(df) === 2) {
    const r = rankOf(from);
    rook = df > 0 ? [sqName(7, r), sqName(5, r)] : [sqName(0, r), sqName(3, r)];
    const rp = next.get(rook[0]);
    if (rp) {
      next.delete(rook[0]);
      next.set(rook[1], rp);
    } else rook = null;
  }
  if (p.type === 'p' && df !== 0 && !target) {
    const epSq = sqName(fileOf(to), rankOf(from));
    const ep = next.get(epSq);
    if (ep && ep.type === 'p' && ep.color !== p.color) {
      captured = { sq: epSq, piece: ep };
      next.delete(epSq);
    }
  }
  next.delete(from);
  const lastRank = p.color === 'w' ? 8 : 1;
  next.set(to, p.type === 'p' && rankOf(to) === lastRank ? { type: promo, color: p.color } : p);
  return { pieces: next, captured, rook };
}

/**
 * Pieces each side has taken (the other colour's losses), biggest first, and
 * white's material lead (negative when black leads). Promotions count as the
 * promoted pawn being gone, the way Lichess shows it.
 */
export function capturedPieces(pieces: Pieces): { takenBy: Record<Color, string[]>; diff: number } {
  const count: Record<Color, Record<string, number>> = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  let material = 0;
  for (const p of pieces.values()) {
    if (p.type === 'k') continue;
    count[p.color][p.type]!++;
    material += (p.color === 'w' ? 1 : -1) * VALUE[p.type]!;
  }
  const lost = (c: Color): string[] => {
    const have = count[c];
    let promoted = 0;
    for (const t of 'nbrq') promoted += Math.max(0, have[t]! - START[t]!);
    const out: string[] = [];
    for (const t of ORDER) {
      const missing = t === 'p' ? Math.max(0, 8 - have.p! - promoted) : Math.max(0, START[t]! - have[t]!);
      for (let i = 0; i < missing; i++) out.push(t);
    }
    return out;
  };
  return { takenBy: { w: lost('b'), b: lost('w') }, diff: material };
}

/**
 * If a king is dropped on its own rook, the castling move it stands for
 * (e1h1 → e1g1). Null when it isn't that.
 */
export function castleFor(pieces: Pieces, from: string, to: string): string | null {
  const k = pieces.get(from);
  const r = pieces.get(to);
  if (k?.type !== 'k' || r?.type !== 'r' || r.color !== k.color || rankOf(from) !== rankOf(to)) return null;
  return sqName(fileOf(to) > fileOf(from) ? 6 : 2, rankOf(from));
}

/**
 * Squares a piece could reach after the opponent's next move, for premoves.
 * Generous on purpose (sliders ignore blockers, pawns may capture diagonally,
 * own pieces may be targets in case they get taken); the move is checked again
 * when it's actually played.
 */
export function premoveTargets(pieces: Pieces, from: string, castling = 'KQkq'): string[] {
  const p = pieces.get(from);
  if (!p) return [];
  const f0 = fileOf(from);
  const r0 = rankOf(from);
  const out = new Set<string>();
  const add = (f: number, r: number) => onBoard(f, r) && out.add(sqName(f, r));
  const ray = (df: number, dr: number) => {
    for (let i = 1; i < 8; i++) add(f0 + df * i, r0 + dr * i);
  };
  const straight = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  const diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
  switch (p.type) {
    case 'p': {
      const dir = p.color === 'w' ? 1 : -1;
      add(f0, r0 + dir);
      if (r0 === (p.color === 'w' ? 2 : 7)) add(f0, r0 + 2 * dir);
      add(f0 - 1, r0 + dir);
      add(f0 + 1, r0 + dir);
      break;
    }
    case 'n':
      for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const) add(f0 + df, r0 + dr);
      break;
    case 'b':
      diag.forEach(([df, dr]) => ray(df, dr));
      break;
    case 'r':
      straight.forEach(([df, dr]) => ray(df, dr));
      break;
    case 'q':
      [...straight, ...diag].forEach(([df, dr]) => ray(df, dr));
      break;
    case 'k': {
      for (const [df, dr] of [...straight, ...diag]) add(f0 + df, r0 + dr);
      const home = p.color === 'w' ? 1 : 8;
      if (from === sqName(4, home)) {
        const rights = p.color === 'w' ? castling.replace(/[a-z]/g, '') : castling.replace(/[A-Z]/g, '').toUpperCase();
        const rookAt = (f: number) => {
          const rp = pieces.get(sqName(f, home));
          return rp?.type === 'r' && rp.color === p.color;
        };
        if (rights.includes('K') && rookAt(7)) add(6, home);
        if (rights.includes('Q') && rookAt(0)) add(2, home);
      }
      break;
    }
  }
  out.delete(from);
  return [...out];
}

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const;
const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/** Whether `by` attacks `sq` on this board. */
export function attacked(pieces: Pieces, sq: string, by: Color): boolean {
  const f0 = fileOf(sq);
  const r0 = rankOf(sq);
  const at = (f: number, r: number) => (onBoard(f, r) ? pieces.get(sqName(f, r)) : undefined);
  const is = (p: Piece | undefined, types: string) => p?.color === by && types.includes(p.type);
  const dir = by === 'w' ? 1 : -1;
  if (is(at(f0 - 1, r0 - dir), 'p') || is(at(f0 + 1, r0 - dir), 'p')) return true;
  if (KNIGHT.some(([df, dr]) => is(at(f0 + df, r0 + dr), 'n'))) return true;
  if ([...STRAIGHT, ...DIAG].some(([df, dr]) => is(at(f0 + df, r0 + dr), 'k'))) return true;
  const slide = (dirs: readonly (readonly [number, number])[], types: string) =>
    dirs.some(([df, dr]) => {
      for (let i = 1; i < 8; i++) {
        const f = f0 + df * i;
        const r = r0 + dr * i;
        if (!onBoard(f, r)) return false;
        const p = pieces.get(sqName(f, r));
        if (p) return is(p, types);
      }
      return false;
    });
  return slide(STRAIGHT, 'rq') || slide(DIAG, 'bq');
}

/** Squares a piece reaches by how it moves, blockers included, ignoring whether its king is left in check. */
export function pseudoTargets(pieces: Pieces, from: string): string[] {
  const p = pieces.get(from);
  if (!p) return [];
  const f0 = fileOf(from);
  const r0 = rankOf(from);
  const out: string[] = [];
  const free = (f: number, r: number) => onBoard(f, r) && !pieces.has(sqName(f, r));
  const enemy = (f: number, r: number) => onBoard(f, r) && pieces.get(sqName(f, r))?.color === (p.color === 'w' ? 'b' : 'w');
  const step = (f: number, r: number) => (free(f, r) || enemy(f, r)) && out.push(sqName(f, r));
  const ray = (dirs: readonly (readonly [number, number])[]) => {
    for (const [df, dr] of dirs) {
      for (let i = 1; i < 8; i++) {
        const f = f0 + df * i;
        const r = r0 + dr * i;
        if (free(f, r)) out.push(sqName(f, r));
        else {
          if (enemy(f, r)) out.push(sqName(f, r));
          break;
        }
      }
    }
  };
  switch (p.type) {
    case 'p': {
      const dir = p.color === 'w' ? 1 : -1;
      if (free(f0, r0 + dir)) {
        out.push(sqName(f0, r0 + dir));
        if (r0 === (p.color === 'w' ? 2 : 7) && free(f0, r0 + 2 * dir)) out.push(sqName(f0, r0 + 2 * dir));
      }
      for (const df of [-1, 1]) if (enemy(f0 + df, r0 + dir)) out.push(sqName(f0 + df, r0 + dir));
      break;
    }
    case 'n':
      KNIGHT.forEach(([df, dr]) => step(f0 + df, r0 + dr));
      break;
    case 'k':
      [...STRAIGHT, ...DIAG].forEach(([df, dr]) => step(f0 + df, r0 + dr));
      break;
    case 'b':
      ray(DIAG);
      break;
    case 'r':
      ray(STRAIGHT);
      break;
    case 'q':
      ray([...STRAIGHT, ...DIAG]);
      break;
  }
  return out;
}

/** Whether moving from→to would leave the mover's own king attacked. */
export function exposesKing(pieces: Pieces, from: string, to: string): boolean {
  const p = pieces.get(from);
  if (!p) return false;
  const after = applyMove(pieces, from, to).pieces;
  const king = [...after].find(([, x]) => x.type === 'k' && x.color === p.color)?.[0];
  return Boolean(king && attacked(after, king, p.color === 'w' ? 'b' : 'w'));
}

/** Where the mover's king is. */
export const kingSquare = (pieces: Pieces, c: Color) => [...pieces].find(([, x]) => x.type === 'k' && x.color === c)?.[0] ?? null;
