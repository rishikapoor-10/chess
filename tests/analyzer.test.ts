import test from 'node:test';
import assert from 'node:assert/strict';
import { DIFFICULTY_PRESETS } from '../src/schemas.ts';
import { analyzeGameMoves } from '../src/engine/analyzer.ts';
import { ChessBoard } from '../src/engine/chess.ts';
import { SearchEngine } from '../src/engine/search.ts';
import { START_FEN } from '../src/engine/types.ts';

test('AI finds mate-in-1 at Club/Master difficulty', () => {
  // White has Queen on f7 and Bishop on c4 vs Black King on e8? Wait: Scholar's mate setup!
  // Black just played Nf6? Wait: White queen on h5, bishop on c4 -> Qxf7#
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const board = ChessBoard.fromFen(fen);
  const engine = new SearchEngine();
  const res = engine.findMoveForDifficulty(board, DIFFICULTY_PRESETS.club);
  assert.equal(board.moveToUci(res.bestMove), 'h5f7');
});

test('Post-game analyzer flags Fool’s Mate blunder and recommends best defense', () => {
  const moves = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
  const summary = analyzeGameMoves(START_FEN, moves, 'w');

  assert.equal(summary.moves.length, 4);
  // White's 2nd move (ply 3: g2g4) allows Qh4# -> blunder!
  const g4Analysis = summary.moves[2];
  assert.equal(g4Analysis.playedSan, 'g4');
  assert.equal(g4Analysis.quality, 'blunder');
  assert.ok(g4Analysis.bestMoveSan !== 'g4', 'should suggest a non-blundering move');
  assert.ok(g4Analysis.allowedMateIn === 1, 'should detect mate-in-1 allowed');
  assert.ok(g4Analysis.coachingReasons.length > 0);
});
