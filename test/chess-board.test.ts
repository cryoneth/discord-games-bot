import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chess } from 'chess.js';
import { applyMove, capturedPieces, castleFor, castlingOf, exposesKing, parseFen, premoveTargets, pseudoTargets, type Pieces } from '../activity/src/games/chess-logic.js';

const placement = (p: Pieces) => [...p].map(([sq, x]) => `${sq}${x.color}${x.type}`).sort().join(',');

/** A seeded random number generator, so failures repeat. */
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

test('applyMove matches chess.js through random games (castling, en passant, promotion)', () => {
  const rand = rng(7);
  let castles = 0;
  let enPassant = 0;
  let promotions = 0;
  for (let g = 0; g < 25; g++) {
    const chess = new Chess();
    for (let ply = 0; ply < 160; ply++) {
      const moves = chess.moves({ verbose: true });
      if (!moves.length) break;
      const m = moves[Math.floor(rand() * moves.length)]!;
      const before = parseFen(chess.fen());
      const castling = castlingOf(chess.fen());
      // Every legal move is among the premove targets, so a premove never hides a real move.
      assert.ok(premoveTargets(before, m.from, castling).includes(m.to), `${chess.fen()} ${m.from}${m.to}`);
      // Legal moves = how pieces move minus those that leave the king attacked (castling and en passant aside).
      const legal = new Set(moves.filter((x) => !x.isKingsideCastle() && !x.isQueensideCastle() && !x.isEnPassant()).map((x) => x.from + x.to));
      const ours = new Set<string>();
      for (const [sq, pc] of before) {
        if (pc.color !== chess.turn()) continue;
        for (const to of pseudoTargets(before, sq)) if (!exposesKing(before, sq, to)) ours.add(sq + to);
      }
      assert.deepEqual([...ours].sort(), [...legal].sort(), chess.fen());
      const res = applyMove(before, m.from, m.to, m.promotion ?? 'q');
      chess.move(m);
      assert.equal(placement(res.pieces), placement(parseFen(chess.fen())), `after ${m.san}`);
      assert.equal(Boolean(res.captured), m.isCapture() || m.isEnPassant(), m.san);
      assert.equal(Boolean(res.rook), m.isKingsideCastle() || m.isQueensideCastle(), m.san);
      if (res.rook) castles++;
      if (m.isEnPassant()) enPassant++;
      if (m.isPromotion()) promotions++;
    }
  }
  assert.ok(castles > 0 && enPassant > 0 && promotions > 0, `covered: ${castles} castles, ${enPassant} e.p., ${promotions} promotions`);
});

test('capturedPieces lists what each side took and the material lead', () => {
  assert.deepEqual(capturedPieces(parseFen(new Chess().fen())), { takenBy: { w: [], b: [] }, diff: 0 });
  const c = new Chess();
  for (const m of ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qxa2', 'Rxa2']) c.move(m);
  const caps = capturedPieces(parseFen(c.fen()));
  assert.deepEqual(caps.takenBy.w, ['q', 'p']);
  assert.deepEqual(caps.takenBy.b, ['p', 'p']);
  assert.equal(caps.diff, 8);
  // A promoted queen: the pawn counts as gone, not an extra queen lost by the other side.
  const promo = capturedPieces(parseFen('rnbqkbnr/pppppppp/8/8/3Q4/8/1PPPPPPP/RNBQKBNR w KQkq - 0 1'));
  assert.deepEqual(promo.takenBy, { w: [], b: [] });
  assert.equal(promo.diff, 8);
});

test('dropping the king on its own rook means castling', () => {
  const p = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.equal(castleFor(p, 'e1', 'h1'), 'g1');
  assert.equal(castleFor(p, 'e1', 'a1'), 'c1');
  assert.equal(castleFor(p, 'e8', 'h8'), 'g8');
  assert.equal(castleFor(p, 'e1', 'h8'), null);
  assert.equal(castleFor(p, 'a1', 'e1'), null);
});

test('premove targets for a knight and castling rights', () => {
  const start = parseFen(new Chess().fen());
  assert.deepEqual(premoveTargets(start, 'g1').sort(), ['e2', 'f3', 'h3']);
  const p = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1');
  assert.ok(premoveTargets(p, 'e1', 'Kq').includes('g1'));
  assert.ok(!premoveTargets(p, 'e1', 'Kq').includes('c1'));
  assert.ok(premoveTargets(p, 'e8', 'Kq').includes('c8'));
  assert.ok(!premoveTargets(p, 'e8', 'Kq').includes('g8'));
});
