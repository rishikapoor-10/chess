import type { DifficultyConfig } from '../schemas.ts';
import { ChessBoard } from './chess.ts';
import { evaluateSideToMove } from './eval.ts';
import {
  moveCaptured,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  PIECE_VALUES_CP,
} from './types.ts';

export const MATE_SCORE = 100000;
export const MATE_THRESHOLD = 90000;

const TT_EXACT = 0;
const TT_LOWER = 1;
const TT_UPPER = 2;

interface TTEntry {
  key: string;
  depth: number;
  score: number;
  flag: number;
  bestMove: number;
}

export interface SearchResult {
  bestMove: number;
  /** Score from White's perspective */
  scoreWhiteCp: number;
  /** Score from side-to-move's perspective */
  scoreSideCp: number;
  depthReached: number;
  nodes: number;
  pvMoves: number[];
  mateIn?: number;
}

export class SearchEngine {
  private tt = new Map<string, TTEntry>();
  private killers: [number, number][] = [];
  private history = new Int32Array(13 * 64);
  private nodes = 0;
  private startTime = 0;
  private timeLimitMs = 1000;
  private stopped = false;

  public clearTables(): void {
    this.tt.clear();
    this.history.fill(0);
  }

  private resetSearchState(timeLimitMs: number): void {
    this.nodes = 0;
    this.startTime = performance.now();
    this.timeLimitMs = timeLimitMs;
    this.stopped = false;
    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    // Age history slightly instead of wiping
    for (let i = 0; i < this.history.length; i++) {
      this.history[i] = this.history[i] >> 1;
    }
    if (this.tt.size > 150000) {
      this.tt.clear();
    }
  }

  private checkTime(): void {
    if ((this.nodes & 1023) === 0) {
      if (performance.now() - this.startTime >= this.timeLimitMs) {
        this.stopped = true;
      }
    }
  }

  private scoreMove(move: number, ttMove: number, ply: number): number {
    if (move === ttMove) return 10_000_000;

    const captured = moveCaptured(move);
    const promo = movePromotion(move);

    if (captured !== 0) {
      const victimVal = PIECE_VALUES_CP[captured] ?? 100;
      const attackerVal = PIECE_VALUES_CP[movePiece(move)] ?? 100;
      return 1_000_000 + victimVal * 10 - attackerVal;
    }

    if (promo !== 0) {
      return 900_000 + (PIECE_VALUES_CP[promo] ?? 0);
    }

    if (ply < 64) {
      if (this.killers[ply][0] === move) return 800_000;
      if (this.killers[ply][1] === move) return 750_000;
    }

    const piece = movePiece(move);
    const to = moveTo(move);
    return this.history[piece * 64 + to];
  }

  private orderMoves(moves: number[], ttMove: number, ply: number): void {
    const scores = new Int32Array(moves.length);
    for (let i = 0; i < moves.length; i++) {
      scores[i] = this.scoreMove(moves[i], ttMove, ply);
    }
    // Simple insertion/selection sort (fast for ~30-40 moves)
    for (let i = 1; i < moves.length; i++) {
      const m = moves[i];
      const s = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < s) {
        moves[j + 1] = moves[j];
        scores[j + 1] = scores[j];
        j--;
      }
      moves[j + 1] = m;
      scores[j + 1] = s;
    }
  }

  private quiescence(pos: ChessBoard, alpha: number, beta: number, ply: number): number {
    this.nodes++;
    this.checkTime();
    if (this.stopped) return 0;

    const inCheck = pos.inCheck();
    let standPat = -MATE_SCORE + ply;

    if (!inCheck) {
      standPat = evaluateSideToMove(pos);
      if (standPat >= beta) return beta;
      if (standPat > alpha) alpha = standPat;
    }

    const moves = pos.generatePseudoLegalMoves(!inCheck);
    this.orderMoves(moves, 0, ply);

    let legalCount = 0;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      // Delta pruning for captures when not in check
      if (!inCheck) {
        const capVal = PIECE_VALUES_CP[moveCaptured(m)] ?? 0;
        const promoVal = movePromotion(m) !== 0 ? 800 : 0;
        if (standPat + capVal + promoVal + 200 < alpha) {
          continue;
        }
      }

      if (!pos.makeMove(m)) continue;
      legalCount++;
      const score = -this.quiescence(pos, -beta, -alpha, ply + 1);
      pos.undoMove();

      if (this.stopped) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }

    if (inCheck && legalCount === 0) {
      return -MATE_SCORE + ply;
    }

    return alpha;
  }

  private negamax(
    pos: ChessBoard,
    depth: number,
    alpha: number,
    beta: number,
    ply: number,
    useQuiescence: boolean,
  ): number {
    this.nodes++;
    this.checkTime();
    if (this.stopped) return 0;

    if (ply > 0) {
      if (pos.halfmoveClock >= 100 || pos.isTwofoldRepetition() || pos.isInsufficientMaterial()) {
        return 0;
      }
    }

    const inCheck = pos.inCheck();
    if (inCheck && ply < 24) {
      depth++; // Check extension
    }

    if (depth <= 0) {
      return useQuiescence ? this.quiescence(pos, alpha, beta, ply) : evaluateSideToMove(pos);
    }

    const origAlpha = alpha;
    const key = pos.hashKey();
    const ttEntry = this.tt.get(key);
    let ttMove = 0;

    if (ttEntry) {
      ttMove = ttEntry.bestMove;
      if (ttEntry.depth >= depth && ply > 0) {
        let score = ttEntry.score;
        if (score > MATE_THRESHOLD) score -= ply;
        else if (score < -MATE_THRESHOLD) score += ply;

        if (ttEntry.flag === TT_EXACT) return score;
        if (ttEntry.flag === TT_LOWER && score > alpha) alpha = score;
        else if (ttEntry.flag === TT_UPPER && score < beta) beta = score;
        if (alpha >= beta) return score;
      }
    }

    const moves = pos.generatePseudoLegalMoves(false);
    this.orderMoves(moves, ttMove, ply);

    let bestScore = -MATE_SCORE - 1;
    let bestMove = 0;
    let legalMoves = 0;

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (!pos.makeMove(m)) continue;
      legalMoves++;

      let score: number;
      if (legalMoves === 1) {
        score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, useQuiescence);
      } else {
        // Principal Variation Search (PVS)
        score = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, ply + 1, useQuiescence);
        if (!this.stopped && score > alpha && score < beta) {
          score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, useQuiescence);
        }
      }

      pos.undoMove();

      if (this.stopped) return 0;

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            if (moveCaptured(m) === 0 && ply < 64) {
              if (this.killers[ply][0] !== m) {
                this.killers[ply][1] = this.killers[ply][0];
                this.killers[ply][0] = m;
              }
              const idx = movePiece(m) * 64 + moveTo(m);
              this.history[idx] = Math.min(500_000, this.history[idx] + depth * depth);
            }
            break;
          }
        }
      }
    }

    if (legalMoves === 0) {
      return inCheck ? -MATE_SCORE + ply : 0;
    }

    let storeScore = bestScore;
    if (storeScore > MATE_THRESHOLD) storeScore += ply;
    else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;

    const flag =
      bestScore <= origAlpha ? TT_UPPER : bestScore >= beta ? TT_LOWER : TT_EXACT;

    this.tt.set(key, {
      key,
      depth,
      score: storeScore,
      flag,
      bestMove,
    });

    return bestScore;
  }

  private extractPv(pos: ChessBoard, firstMove: number, maxLen = 8): number[] {
    const pv: number[] = [];
    const seen = new Set<string>();
    const clone = pos.clone();

    let current = firstMove;
    for (let i = 0; i < maxLen && current !== 0; i++) {
      const legal = clone.generateLegalMoves();
      if (!legal.includes(current)) break;
      pv.push(current);
      if (!clone.makeMove(current)) break;
      const k = clone.hashKey();
      if (seen.has(k)) break;
      seen.add(k);
      const entry = this.tt.get(k);
      current = entry?.bestMove ?? 0;
    }
    return pv;
  }

  public searchExact(
    pos: ChessBoard,
    maxDepth: number,
    timeLimitMs: number,
    useQuiescence = true,
  ): SearchResult {
    const legal = pos.generateLegalMoves();
    if (legal.length === 0) {
      const inCheck = pos.inCheck();
      const scoreSideCp = inCheck ? -MATE_SCORE : 0;
      const scoreWhiteCp = pos.turn === 'w' ? scoreSideCp : -scoreSideCp;
      return {
        bestMove: 0,
        scoreWhiteCp,
        scoreSideCp,
        depthReached: 0,
        nodes: 1,
        pvMoves: [],
      };
    }

    this.resetSearchState(timeLimitMs);

    let bestMove = legal[0];
    let bestScoreSide = 0;
    let depthReached = 0;

    for (let d = 1; d <= maxDepth; d++) {
      const score = this.negamax(pos, d, -MATE_SCORE - 10, MATE_SCORE + 10, 0, useQuiescence);
      if (this.stopped && d > 1) {
        break;
      }
      const entry = this.tt.get(pos.hashKey());
      if (entry && entry.bestMove !== 0 && legal.includes(entry.bestMove)) {
        bestMove = entry.bestMove;
        bestScoreSide = score;
        depthReached = d;
      } else {
        bestScoreSide = score;
        depthReached = d;
      }

      if (Math.abs(bestScoreSide) > MATE_THRESHOLD) {
        break; // Forced mate found
      }
      if (performance.now() - this.startTime > timeLimitMs * 0.65) {
        break;
      }
    }

    const scoreWhiteCp = pos.turn === 'w' ? bestScoreSide : -bestScoreSide;
    const pvMoves = this.extractPv(pos, bestMove, 8);

    let mateIn: number | undefined;
    if (Math.abs(bestScoreSide) > MATE_THRESHOLD) {
      const pliesToMate = MATE_SCORE - Math.abs(bestScoreSide);
      mateIn = Math.max(1, Math.ceil(pliesToMate / 2));
    }

    return {
      bestMove,
      scoreWhiteCp,
      scoreSideCp: bestScoreSide,
      depthReached,
      nodes: this.nodes,
      pvMoves,
      mateIn,
    };
  }

  /**
   * Finds a move tailored to the configured AI difficulty level.
   */
  public findMoveForDifficulty(pos: ChessBoard, config: DifficultyConfig): SearchResult {
    const legal = pos.generateLegalMoves();
    if (legal.length === 0) {
      return this.searchExact(pos, 1, 50, false);
    }

    // For strong levels (no noise / no blunder), use full iterative deepening
    if (config.noiseCp === 0 && config.blunderChance === 0) {
      return this.searchExact(pos, config.depth, config.timeLimitMs, config.useQuiescence);
    }

    // For Beginner/Casual, score every root move at target depth and inject human-like variance
    this.resetSearchState(config.timeLimitMs);
    const scoredMoves: { move: number; scoreSide: number }[] = [];

    for (const m of legal) {
      pos.makeMove(m);
      const score =
        config.depth <= 1
          ? -evaluateSideToMove(pos)
          : -this.negamax(
              pos,
              config.depth - 1,
              -MATE_SCORE - 10,
              MATE_SCORE + 10,
              1,
              config.useQuiescence,
            );
      pos.undoMove();
      scoredMoves.push({ move: m, scoreSide: score });
      if (this.stopped) break;
    }

    scoredMoves.sort((a, b) => b.scoreSide - a.scoreSide);

    let chosen = scoredMoves[0];

    // Intentional blunder roll (still avoids walking into obvious mate-in-1 if better exists)
    if (scoredMoves.length > 1 && Math.random() < config.blunderChance) {
      const nonSelfMate = scoredMoves.filter((s) => s.scoreSide > -MATE_THRESHOLD + 5);
      const pool = nonSelfMate.length > 1 ? nonSelfMate : scoredMoves;
      const maxIdx = Math.min(pool.length - 1, Math.max(1, Math.floor(pool.length * 0.65)));
      const idx = 1 + Math.floor(Math.random() * maxIdx);
      chosen = pool[Math.min(idx, pool.length - 1)];
    } else if (config.noiseCp > 0) {
      let bestNoisy = -Infinity;
      for (const item of scoredMoves) {
        // Don't throw away a mate-in-1 trivially unless noise dominates
        const jitter = (Math.random() * 2 - 1) * config.noiseCp;
        const noisy = item.scoreSide + jitter;
        if (noisy > bestNoisy) {
          bestNoisy = noisy;
          chosen = item;
        }
      }
    }

    const scoreWhiteCp = pos.turn === 'w' ? chosen.scoreSide : -chosen.scoreSide;
    return {
      bestMove: chosen.move,
      scoreWhiteCp,
      scoreSideCp: chosen.scoreSide,
      depthReached: config.depth,
      nodes: this.nodes,
      pvMoves: [chosen.move],
    };
  }
}

export function formatMoveTuple(pos: ChessBoard, move: number): { from: number; to: number; uci: string; san: string } {
  return {
    from: moveFrom(move),
    to: moveTo(move),
    uci: pos.moveToUci(move),
    san: pos.moveToSan(move),
  };
}
