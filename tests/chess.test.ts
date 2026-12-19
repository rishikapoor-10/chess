import test from 'node:test';
import assert from 'node:assert/strict';
import { ChessBoard } from '../src/engine/chess.ts';

test('Perft on starting position up to depth 3', () => {
  const board = ChessBoard.fromFen();
  assert.equal(board.perft(1), 20);
  assert.equal(board.perft(2), 400);
  assert.equal(board.perft(3), 8902);
});

test('Perft on Kiwipete position up to depth 2', () => {
  const fen = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
  const board = ChessBoard.fromFen(fen);
  assert.equal(board.perft(1), 48);
  assert.equal(board.perft(2), 2039);
});

test('En passant horizontal pin is illegal', () => {
  const fen = '8/8/8/8/k2Pp2Q/8/8/3K4 b - d3 0 1';
  const board = ChessBoard.fromFen(fen);
  const legalUcis = board.generateLegalMoves().map((m) => board.moveToUci(m));
  assert.equal(legalUcis.includes('e4d3'), false, 'e4d3 exposes king to queen on h4');
});

test('En passant legal when not pinned', () => {
  const fen = '4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1';
  const board = ChessBoard.fromFen(fen);
  const legalUcis = board.generateLegalMoves().map((m) => board.moveToUci(m));
  assert.equal(legalUcis.includes('e4d3'), true);
  const move = board.uciToMove('e4d3');
  assert.ok(move !== null);
  assert.equal(board.moveToSan(move), 'exd3');
});

test('Castling prevented through check', () => {
  // Rook on f8 attacks f1
  const fen = 'k4r2/8/8/8/8/8/8/R3K2R w KQ - 0 1';
  const board = ChessBoard.fromFen(fen);
  const legalUcis = board.generateLegalMoves().map((m) => board.moveToUci(m));
  assert.equal(legalUcis.includes('e1g1'), false, 'cannot castle kingside through f1 check');
  assert.equal(legalUcis.includes('e1c1'), true, 'can castle queenside');
});

test('Checkmate and stalemate detection', () => {
  // Fool's mate
  const mateBoard = ChessBoard.fromFen();
  for (const uci of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) {
    const m = mateBoard.uciToMove(uci);
    assert.ok(m !== null);
    assert.equal(mateBoard.makeMove(m), true);
  }
  assert.equal(mateBoard.getGameStatus(), 'checkmate');

  // Stalemate: Black king on h8, white queen on f7, white king on g6 (black to move)
  const staleBoard = ChessBoard.fromFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(staleBoard.getGameStatus(), 'stalemate');
});

test('Threefold repetition and insufficient material', () => {
  const board = ChessBoard.fromFen();
  const seq = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'];
  for (const uci of seq) {
    const m = board.uciToMove(uci);
    assert.ok(m !== null);
    board.makeMove(m);
  }
  assert.equal(board.getGameStatus(), 'draw_repetition');

  const kbnk = ChessBoard.fromFen('8/8/8/4k3/8/8/3B4/4K3 w - - 0 1');
  assert.equal(kbnk.getGameStatus(), 'draw_insufficient');
});

test('SAN disambiguation and promotion notation', () => {
  // Two rooks on a1 and e1 can both move to c1
  const board = ChessBoard.fromFen('7k/8/8/8/8/8/8/R3R1K1 w - - 0 1');
  const m1 = board.uciToMove('a1c1');
  const m2 = board.uciToMove('e1c1');
  assert.ok(m1 && m2);
  assert.equal(board.moveToSan(m1), 'Rac1');
  assert.equal(board.moveToSan(m2), 'Rec1');

  const promoBoard = ChessBoard.fromFen('3qk3/4P3/8/8/8/8/8/4K3 w - - 0 1');
  const pm = promoBoard.uciToMove('e7d8q');
  assert.ok(pm);
  assert.equal(promoBoard.moveToSan(pm), 'exd8=Q+');
});
