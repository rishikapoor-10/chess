import {
  type Color,
  type MoveAnalysis,
  type MoveQuality,
  type PostGameSummary,
  PostGameSummarySchema,
} from '../schemas.ts';
import { ChessBoard } from './chess.ts';
import { MATE_SCORE, MATE_THRESHOLD, SearchEngine } from './search.ts';
import {
  EMPTY,
  FLAG_CASTLE_K,
  FLAG_CASTLE_Q,
  moveCaptured,
  moveFlags,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  PIECE_VALUES_CP,
  pieceToType,
  sqToAlg,
} from './types.ts';

const CENTER_SQUARES = new Set([27, 28, 35, 36]); // d5, e5, d4, e4

function cpToWinPct(cp: number): number {
  const clamped = Math.max(-1500, Math.min(1500, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

function moveAccuracyFromWinDrop(winDrop: number): number {
  const drop = Math.max(0, winDrop);
  const raw = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

function classifyMove(
  cpLoss: number,
  isExactBest: boolean,
  missedMateIn: number | undefined,
  allowedMateIn: number | undefined,
  bestEvalSideCp: number,
  playedEvalSideCp: number,
): MoveQuality {
  if (isExactBest) return 'best';
  if (allowedMateIn !== undefined && bestEvalSideCp > -MATE_THRESHOLD) {
    return 'blunder';
  }
  if (missedMateIn !== undefined) {
    return playedEvalSideCp < 200 ? 'blunder' : 'mistake';
  }
  if (cpLoss <= 10) return 'best';
  if (cpLoss <= 35) return 'excellent';
  if (cpLoss <= 75) return 'good';
  if (cpLoss <= 140) return 'inaccuracy';
  if (cpLoss <= 280) return 'mistake';
  return 'blunder';
}

function pvToSan(pos: ChessBoard, pvMoves: number[]): string[] {
  const clone = pos.clone();
  const sans: string[] = [];
  for (const m of pvMoves) {
    const legal = clone.generateLegalMoves();
    if (!legal.includes(m)) break;
    sans.push(clone.moveToSan(m, legal));
    if (!clone.makeMove(m)) break;
  }
  return sans;
}

function generateCoachingTips(
  posBefore: ChessBoard,
  playedMove: number,
  bestMove: number,
  playedSan: string,
  bestSan: string,
  quality: MoveQuality,
  cpLoss: number,
  ply: number,
  missedMateIn?: number,
  allowedMateIn?: number,
): { summary: string; reasons: string[] } {
  const mover = posBefore.turn;
  const opponent: Color = mover === 'w' ? 'b' : 'w';
  const reasons: string[] = [];

  if (quality === 'best') {
    const captured = moveCaptured(playedMove);
    const flags = moveFlags(playedMove);
    if (flags === FLAG_CASTLE_K || flags === FLAG_CASTLE_Q) {
      return {
        summary: `${playedSan} is the top engine choice — securing king safety and activating your rook.`,
        reasons: ['Tucks the king away from central tactics and connects your rooks.'],
      };
    }
    if (captured !== EMPTY) {
      return {
        summary: `${playedSan} is the strongest move, winning key material cleanly.`,
        reasons: [`Captures the ${ChessBoard.pieceLabel(captured)} on ${sqToAlg(moveTo(playedMove))} at the optimal moment.`],
      };
    }
    return {
      summary: `${playedSan} matches the engine's #1 recommendation.`,
      reasons: ['Maintains maximum evaluation without conceding tactical counterplay.'],
    };
  }

  if (quality === 'excellent' || quality === 'good') {
    reasons.push(
      `Engine slightly preferred ${bestSan} (difference of ${(cpLoss / 100).toFixed(2)} pawns).`,
    );
    return {
      summary: `${playedSan} is a solid ${quality} move. ${bestSan} was marginally sharper.`,
      reasons,
    };
  }

  // Inaccuracy, mistake, or blunder -> give concrete chess guidance!
  if (allowedMateIn !== undefined) {
    reasons.push(
      `${playedSan} walks into a forced checkmate in ${allowedMateIn} move${allowedMateIn > 1 ? 's' : ''}.`,
    );
  }
  if (missedMateIn !== undefined) {
    reasons.push(
      `${bestSan} started a forced checkmate in ${missedMateIn}!`,
    );
  }

  // Check if playedMove left the moved piece hanging or vulnerable to cheaper piece
  const posAfterPlayed = posBefore.clone();
  if (posAfterPlayed.makeMove(playedMove)) {
    const pTo = moveTo(playedMove);
    const movedPiece = posAfterPlayed.board[pTo];
    const movedVal = PIECE_VALUES_CP[movedPiece] ?? 0;
    const isAttacked = posAfterPlayed.isSquareAttacked(pTo, opponent);
    const isDefended = posAfterPlayed.isSquareAttacked(pTo, mover);

    if (isAttacked && !isDefended && movedVal >= 300) {
      reasons.push(
        `${playedSan} leaves your ${ChessBoard.pieceLabel(movedPiece)} on ${sqToAlg(pTo)} undefended and vulnerable to capture.`,
      );
    } else if (isAttacked && movedVal >= 500) {
      reasons.push(
        `Places your ${ChessBoard.pieceLabel(movedPiece)} on ${sqToAlg(pTo)} under direct attack.`,
      );
    }
  }

  // Check what made bestMove strong
  const bestCap = moveCaptured(bestMove);
  const playedCap = moveCaptured(playedMove);
  const bestCapVal = PIECE_VALUES_CP[bestCap] ?? 0;
  const playedCapVal = PIECE_VALUES_CP[playedCap] ?? 0;

  if (bestCap !== EMPTY && bestCapVal > playedCapVal) {
    reasons.push(
      `${bestSan} captures the ${ChessBoard.pieceLabel(bestCap)} on ${sqToAlg(moveTo(bestMove))}, gaining material.`,
    );
  }

  if (movePromotion(bestMove) !== 0 && movePromotion(playedMove) === 0) {
    reasons.push(
      `${bestSan} promotes your pawn into a decisive new piece.`,
    );
  }

  const bestFlags = moveFlags(bestMove);
  if (bestFlags === FLAG_CASTLE_K || bestFlags === FLAG_CASTLE_Q) {
    reasons.push(
      `${bestSan} castles your king to safety and brings the rook into play.`,
    );
  }

  // Check if bestMove delivers check
  const posAfterBest = posBefore.clone();
  if (posAfterBest.makeMove(bestMove) && posAfterBest.inCheck()) {
    reasons.push(
      `${bestSan} puts the opponent's king in check, seizing the initiative.`,
    );
  }

  // Opening development / center control heuristic
  if (ply <= 14 && reasons.length < 2) {
    const bPiece = movePiece(bestMove);
    const bType = pieceToType(bPiece);
    const bFromRank = moveFrom(bestMove) >> 3;
    const backRank = mover === 'w' ? 7 : 0;
    if ((bType === 'n' || bType === 'b') && bFromRank === backRank) {
      reasons.push(
        `${bestSan} develops a minor piece toward active squares in the opening.`,
      );
    } else if (CENTER_SQUARES.has(moveTo(bestMove)) && !CENTER_SQUARES.has(moveTo(playedMove))) {
      reasons.push(
        `${bestSan} fights for control of the central squares.`,
      );
    }
  }

  if (reasons.length === 0) {
    reasons.push(
      `${bestSan} preserves a stronger positional and tactical balance (~${(cpLoss / 100).toFixed(1)} pawns better).`,
    );
  } else {
    reasons.push(
      `Playing ${bestSan} instead of ${playedSan} saves roughly ${(cpLoss / 100).toFixed(1)} pawns of advantage.`,
    );
  }

  const label =
    quality === 'blunder'
      ? 'Critical blunder'
      : quality === 'mistake'
        ? 'Costly mistake'
        : 'Suboptimal inaccuracy';

  return {
    summary: `${label}: ${bestSan} was significantly stronger than ${playedSan}.`,
    reasons: reasons.slice(0, 3),
  };
}

export function analyzeGameMoves(
  initialFen: string,
  movesUci: string[],
  playerColor: Color,
  onProgress?: (current: number, total: number) => void,
): PostGameSummary {
  const engine = new SearchEngine();
  const pos = ChessBoard.fromFen(initialFen);

  const analyzedMoves: MoveAnalysis[] = [];
  const counts = {
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };

  let playerAccSum = 0;
  let playerMoveCount = 0;
  let aiAccSum = 0;
  let aiMoveCount = 0;
  let playerCpLossSum = 0;

  // Depth 4 / 320ms per position keeps a 40-move game review snappy (~8-14s total) with tactical precision
  const total = movesUci.length;
  const analysisDepth = total > 60 ? 3 : 4;
  const timePerPos = total > 60 ? 160 : 280;

  for (let i = 0; i < total; i++) {
    onProgress?.(i, total);

    const uci = movesUci[i];
    const playedMove = pos.uciToMove(uci);
    if (playedMove === null) {
      throw new Error(`Invalid move in game history at ply ${i + 1}: ${uci}`);
    }

    const mover = pos.turn;
    const legal = pos.generateLegalMoves();
    const playedSan = pos.moveToSan(playedMove, legal);

    // 1. Evaluate position BEFORE move to find Best Move + PV
    const preSearch = engine.searchExact(pos, analysisDepth, timePerPos, true);
    const bestMove = preSearch.bestMove || playedMove;
    const bestSan = pos.moveToSan(bestMove, legal);
    const bestUci = pos.moveToUci(bestMove);
    const pvSan = pvToSan(pos, preSearch.pvMoves);
    const pvUci = preSearch.pvMoves.map((m) => pos.moveToUci(m));

    const evalBeforeWhiteCp = preSearch.scoreWhiteCp;
    const bestEvalWhiteCp = preSearch.scoreWhiteCp;
    const bestEvalSideCp = preSearch.scoreSideCp;

    // 2. Apply the actual played move and evaluate resulting position
    const posBefore = pos.clone();
    pos.makeMove(playedMove);

    let evalAfterWhiteCp: number;
    let playedEvalSideCp: number;
    let allowedMateIn: number | undefined;

    if (playedMove === bestMove) {
      evalAfterWhiteCp = bestEvalWhiteCp;
      playedEvalSideCp = bestEvalSideCp;
    } else {
      const oppLegal = pos.generateLegalMoves();
      if (oppLegal.length === 0) {
        if (pos.inCheck()) {
          // Mover just delivered checkmate!
          playedEvalSideCp = MATE_SCORE - 1;
        } else {
          // Stalemate
          playedEvalSideCp = 0;
        }
        evalAfterWhiteCp = mover === 'w' ? playedEvalSideCp : -playedEvalSideCp;
      } else {
        const postSearch = engine.searchExact(
          pos,
          Math.max(2, analysisDepth - 1),
          Math.round(timePerPos * 0.75),
          true,
        );
        // postSearch is from opponent's perspective, negate for mover's perspective
        playedEvalSideCp = -postSearch.scoreSideCp;
        evalAfterWhiteCp = postSearch.scoreWhiteCp;
        if (postSearch.scoreSideCp > MATE_THRESHOLD && postSearch.mateIn !== undefined) {
          allowedMateIn = postSearch.mateIn;
        }
      }
    }

    const missedMateIn =
      bestEvalSideCp > MATE_THRESHOLD && playedEvalSideCp <= MATE_THRESHOLD
        ? preSearch.mateIn
        : undefined;

    // Clamp mate scores to +-1500 cp when calculating numerical cpLoss so accuracy stays smooth
    const clampedBest = Math.max(-1500, Math.min(1500, bestEvalSideCp));
    const clampedPlayed = Math.max(-1500, Math.min(1500, playedEvalSideCp));
    const cpLoss =
      playedMove === bestMove ? 0 : Math.max(0, clampedBest - clampedPlayed);

    const quality = classifyMove(
      cpLoss,
      playedMove === bestMove,
      missedMateIn,
      allowedMateIn,
      bestEvalSideCp,
      playedEvalSideCp,
    );

    // Win% drop for accuracy
    const winBefore = cpToWinPct(bestEvalSideCp);
    const winAfter = cpToWinPct(playedEvalSideCp);
    const moveAcc = moveAccuracyFromWinDrop(winBefore - winAfter);

    if (mover === playerColor) {
      playerAccSum += moveAcc;
      playerMoveCount++;
      playerCpLossSum += cpLoss;
      if (quality !== 'book') {
        counts[quality]++;
      }
    } else {
      aiAccSum += moveAcc;
      aiMoveCount++;
    }

    const { summary, reasons } = generateCoachingTips(
      posBefore,
      playedMove,
      bestMove,
      playedSan,
      bestSan,
      quality,
      cpLoss,
      i + 1,
      missedMateIn,
      allowedMateIn,
    );

    analyzedMoves.push({
      ply: i + 1,
      color: mover,
      playedSan,
      playedUci: uci,
      playedFrom: moveFrom(playedMove),
      playedTo: moveTo(playedMove),
      bestMoveSan: bestSan,
      bestMoveUci: bestUci,
      bestFrom: moveFrom(bestMove),
      bestTo: moveTo(bestMove),
      evalBeforeWhiteCp,
      evalAfterWhiteCp,
      bestEvalWhiteCp,
      cpLoss,
      quality,
      pvSan,
      pvUci,
      coachingSummary: summary,
      coachingReasons: reasons,
      missedMateIn,
      allowedMateIn,
    });
  }

  onProgress?.(total, total);

  const summary: PostGameSummary = {
    playerColor,
    playerAccuracy:
      playerMoveCount > 0 ? Math.round((playerAccSum / playerMoveCount) * 10) / 10 : 100,
    aiAccuracy:
      aiMoveCount > 0 ? Math.round((aiAccSum / aiMoveCount) * 10) / 10 : 100,
    averageCpLoss:
      playerMoveCount > 0 ? Math.round(playerCpLossSum / playerMoveCount) : 0,
    counts,
    moves: analyzedMoves,
  };

  return PostGameSummarySchema.parse(summary);
}
