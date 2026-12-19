import type { Color, GameStatus } from '../schemas.ts';
import {
  algToSq,
  BB,
  BK,
  BK_CASTLE,
  BN,
  BP,
  BQ,
  BQ_CASTLE,
  BR,
  EMPTY,
  encodeMove,
  fenCharToPiece,
  FLAG_CASTLE_K,
  FLAG_CASTLE_Q,
  FLAG_DOUBLE_PUSH,
  FLAG_EP,
  FLAG_NONE,
  isBlackPiece,
  isWhitePiece,
  moveCaptured,
  moveFlags,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  pieceColor,
  pieceToFenChar,
  pieceToPromotion,
  pieceToType,
  sqToAlg,
  START_FEN,
  WB,
  WK,
  WK_CASTLE,
  WN,
  WP,
  WQ,
  WQ_CASTLE,
  WR,
} from './types.ts';
import {
  CASTLE_HASH_HI,
  CASTLE_HASH_LO,
  EP_FILE_HASH_HI,
  EP_FILE_HASH_LO,
  PIECE_HASH_HI,
  PIECE_HASH_LO,
  TURN_HASH_HI,
  TURN_HASH_LO,
} from './zobrist.ts';

interface UndoEntry {
  move: number;
  castling: number;
  epSquare: number;
  halfmoveClock: number;
  hashHi: number;
  hashLo: number;
  kingSqW: number;
  kingSqB: number;
}

// Castling rights mask cleared when moving from or capturing on a square
const CASTLE_MASK = new Uint8Array(64).fill(15);
CASTLE_MASK[0] = ~BQ_CASTLE & 15; // a8
CASTLE_MASK[4] = ~(BK_CASTLE | BQ_CASTLE) & 15; // e8
CASTLE_MASK[7] = ~BK_CASTLE & 15; // h8
CASTLE_MASK[56] = ~WQ_CASTLE & 15; // a1
CASTLE_MASK[60] = ~(WK_CASTLE | WQ_CASTLE) & 15; // e1
CASTLE_MASK[63] = ~WK_CASTLE & 15; // h1

const KNIGHT_OFFSETS: readonly [number, number][] = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];

const KING_OFFSETS: readonly [number, number][] = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

const BISHOP_DIRS: readonly [number, number][] = [
  [-1, -1], [-1, 1], [1, -1], [1, 1],
];

const ROOK_DIRS: readonly [number, number][] = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
];

const QUEEN_DIRS: readonly [number, number][] = [
  ...BISHOP_DIRS,
  ...ROOK_DIRS,
];

export class ChessBoard {
  public readonly board = new Uint8Array(64);
  public turn: Color = 'w';
  public castling = 0;
  public epSquare = -1;
  public halfmoveClock = 0;
  public fullmoveNumber = 1;
  public kingSq: [number, number] = [60, 4]; // [white, black]
  public hashHi = 0;
  public hashLo = 0;
  private undoStack: UndoEntry[] = [];
  private positionKeys: string[] = [];

  private constructor() {}

  public static fromFen(fen: string = START_FEN): ChessBoard {
    const pos = new ChessBoard();
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4) {
      throw new Error(`Invalid FEN: ${fen}`);
    }

    const [placement, activeColor, castlingStr, epStr, halfmoveStr, fullmoveStr] = parts;
    const ranks = placement.split('/');
    if (ranks.length !== 8) {
      throw new Error(`Invalid FEN rank count: ${fen}`);
    }

    pos.kingSq = [-1, -1];
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of ranks[r]) {
        if (ch >= '1' && ch <= '8') {
          f += Number(ch);
        } else {
          const piece = fenCharToPiece(ch);
          if (piece === EMPTY || f > 7) {
            throw new Error(`Invalid FEN piece '${ch}' in ${fen}`);
          }
          const sq = (r << 3) | f;
          pos.board[sq] = piece;
          if (piece === WK) pos.kingSq[0] = sq;
          if (piece === BK) pos.kingSq[1] = sq;
          f++;
        }
      }
      if (f !== 8) {
        throw new Error(`Invalid FEN rank length in ${fen}`);
      }
    }

    if (pos.kingSq[0] === -1 || pos.kingSq[1] === -1) {
      throw new Error(`FEN missing king: ${fen}`);
    }

    pos.turn = activeColor === 'b' ? 'b' : 'w';
    pos.castling = 0;
    if (castlingStr.includes('K')) pos.castling |= WK_CASTLE;
    if (castlingStr.includes('Q')) pos.castling |= WQ_CASTLE;
    if (castlingStr.includes('k')) pos.castling |= BK_CASTLE;
    if (castlingStr.includes('q')) pos.castling |= BQ_CASTLE;

    pos.epSquare = epStr === '-' ? -1 : algToSq(epStr);
    pos.halfmoveClock = halfmoveStr ? Math.max(0, parseInt(halfmoveStr, 10) || 0) : 0;
    pos.fullmoveNumber = fullmoveStr ? Math.max(1, parseInt(fullmoveStr, 10) || 1) : 1;

    pos.recomputeHash();
    pos.positionKeys = [pos.hashKey()];
    return pos;
  }

  public clone(): ChessBoard {
    const copy = new ChessBoard();
    copy.board.set(this.board);
    copy.turn = this.turn;
    copy.castling = this.castling;
    copy.epSquare = this.epSquare;
    copy.halfmoveClock = this.halfmoveClock;
    copy.fullmoveNumber = this.fullmoveNumber;
    copy.kingSq = [this.kingSq[0], this.kingSq[1]];
    copy.hashHi = this.hashHi;
    copy.hashLo = this.hashLo;
    copy.undoStack = this.undoStack.map((u) => ({ ...u }));
    copy.positionKeys = [...this.positionKeys];
    return copy;
  }

  public hashKey(): string {
    return `${this.hashHi >>> 0}:${this.hashLo >>> 0}`;
  }

  private recomputeHash(): void {
    let hi = 0;
    let lo = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p !== EMPTY) {
        hi ^= PIECE_HASH_HI[p * 64 + sq];
        lo ^= PIECE_HASH_LO[p * 64 + sq];
      }
    }
    if (this.turn === 'b') {
      hi ^= TURN_HASH_HI;
      lo ^= TURN_HASH_LO;
    }
    hi ^= CASTLE_HASH_HI[this.castling];
    lo ^= CASTLE_HASH_LO[this.castling];
    if (this.epSquare !== -1) {
      const f = this.epSquare & 7;
      hi ^= EP_FILE_HASH_HI[f];
      lo ^= EP_FILE_HASH_LO[f];
    }
    this.hashHi = hi >>> 0;
    this.hashLo = lo >>> 0;
  }

  public toFen(): string {
    const ranks: string[] = [];
    for (let r = 0; r < 8; r++) {
      let emptyCount = 0;
      let row = '';
      for (let f = 0; f < 8; f++) {
        const p = this.board[(r << 3) | f];
        if (p === EMPTY) {
          emptyCount++;
        } else {
          if (emptyCount > 0) {
            row += String(emptyCount);
            emptyCount = 0;
          }
          row += pieceToFenChar(p);
        }
      }
      if (emptyCount > 0) row += String(emptyCount);
      ranks.push(row);
    }

    let castle = '';
    if (this.castling & WK_CASTLE) castle += 'K';
    if (this.castling & WQ_CASTLE) castle += 'Q';
    if (this.castling & BK_CASTLE) castle += 'k';
    if (this.castling & BQ_CASTLE) castle += 'q';
    if (!castle) castle = '-';

    const ep = this.epSquare === -1 ? '-' : sqToAlg(this.epSquare);
    return `${ranks.join('/')} ${this.turn} ${castle} ${ep} ${this.halfmoveClock} ${this.fullmoveNumber}`;
  }

  public isSquareAttacked(sq: number, byColor: Color): boolean {
    const r = sq >> 3;
    const f = sq & 7;

    // Pawns
    if (byColor === 'w') {
      // White pawns attack from r+1, f+-1 (moving upward toward rank 0)
      if (r < 7) {
        if (f > 0 && this.board[((r + 1) << 3) | (f - 1)] === WP) return true;
        if (f < 7 && this.board[((r + 1) << 3) | (f + 1)] === WP) return true;
      }
    } else {
      // Black pawns attack from r-1, f+-1
      if (r > 0) {
        if (f > 0 && this.board[((r - 1) << 3) | (f - 1)] === BP) return true;
        if (f < 7 && this.board[((r - 1) << 3) | (f + 1)] === BP) return true;
      }
    }

    // Knights
    const knight = byColor === 'w' ? WN : BN;
    for (let i = 0; i < 8; i++) {
      const nr = r + KNIGHT_OFFSETS[i][0];
      const nf = f + KNIGHT_OFFSETS[i][1];
      if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
        if (this.board[(nr << 3) | nf] === knight) return true;
      }
    }

    // Kings
    const king = byColor === 'w' ? WK : BK;
    for (let i = 0; i < 8; i++) {
      const kr = r + KING_OFFSETS[i][0];
      const kf = f + KING_OFFSETS[i][1];
      if (kr >= 0 && kr < 8 && kf >= 0 && kf < 8) {
        if (this.board[(kr << 3) | kf] === king) return true;
      }
    }

    // Bishops / Queens (diagonals)
    const bishop = byColor === 'w' ? WB : BB;
    const queen = byColor === 'w' ? WQ : BQ;
    for (let d = 0; d < 4; d++) {
      const dr = BISHOP_DIRS[d][0];
      const df = BISHOP_DIRS[d][1];
      let nr = r + dr;
      let nf = f + df;
      while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
        const p = this.board[(nr << 3) | nf];
        if (p !== EMPTY) {
          if (p === bishop || p === queen) return true;
          break;
        }
        nr += dr;
        nf += df;
      }
    }

    // Rooks / Queens (orthogonals)
    const rook = byColor === 'w' ? WR : BR;
    for (let d = 0; d < 4; d++) {
      const dr = ROOK_DIRS[d][0];
      const df = ROOK_DIRS[d][1];
      let nr = r + dr;
      let nf = f + df;
      while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
        const p = this.board[(nr << 3) | nf];
        if (p !== EMPTY) {
          if (p === rook || p === queen) return true;
          break;
        }
        nr += dr;
        nf += df;
      }
    }

    return false;
  }

  public inCheck(color: Color = this.turn): boolean {
    const kSq = color === 'w' ? this.kingSq[0] : this.kingSq[1];
    return this.isSquareAttacked(kSq, color === 'w' ? 'b' : 'w');
  }

  public generatePseudoLegalMoves(capturesOnly = false): number[] {
    const moves: number[] = [];
    const us = this.turn;
    const isUs = us === 'w' ? isWhitePiece : isBlackPiece;
    const isThem = us === 'w' ? isBlackPiece : isWhitePiece;

    const pawn = us === 'w' ? WP : BP;
    const knight = us === 'w' ? WN : BN;
    const bishop = us === 'w' ? WB : BB;
    const rook = us === 'w' ? WR : BR;
    const queen = us === 'w' ? WQ : BQ;
    const king = us === 'w' ? WK : BK;

    const forward = us === 'w' ? -8 : 8;
    const startRank = us === 'w' ? 6 : 1;
    const promoRank = us === 'w' ? 0 : 7;
    const promos = us === 'w' ? [WQ, WR, WB, WN] : [BQ, BR, BB, BN];

    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (!isUs(p)) continue;

      const r = sq >> 3;
      const f = sq & 7;

      if (p === pawn) {
        const oneStep = sq + forward;
        const oneRank = oneStep >> 3;

        // Quiet pawn pushes
        if (!capturesOnly && oneStep >= 0 && oneStep < 64 && this.board[oneStep] === EMPTY) {
          if (oneRank === promoRank) {
            for (const pr of promos) {
              moves.push(encodeMove(sq, oneStep, p, EMPTY, pr, FLAG_NONE));
            }
          } else {
            moves.push(encodeMove(sq, oneStep, p, EMPTY, 0, FLAG_NONE));
            if (r === startRank) {
              const twoStep = oneStep + forward;
              if (this.board[twoStep] === EMPTY) {
                moves.push(encodeMove(sq, twoStep, p, EMPTY, 0, FLAG_DOUBLE_PUSH));
              }
            }
          }
        } else if (capturesOnly && oneRank === promoRank && oneStep >= 0 && oneStep < 64 && this.board[oneStep] === EMPTY) {
          // Queen promotion push is tactical enough for quiescence
          moves.push(encodeMove(sq, oneStep, p, EMPTY, promos[0], FLAG_NONE));
        }

        // Pawn captures
        for (const df of [-1, 1]) {
          const nf = f + df;
          if (nf < 0 || nf > 7) continue;
          const capSq = ((r + (us === 'w' ? -1 : 1)) << 3) | nf;
          if (capSq < 0 || capSq >= 64) continue;
          const target = this.board[capSq];
          if (isThem(target)) {
            if ((capSq >> 3) === promoRank) {
              for (const pr of promos) {
                moves.push(encodeMove(sq, capSq, p, target, pr, FLAG_NONE));
              }
            } else {
              moves.push(encodeMove(sq, capSq, p, target, 0, FLAG_NONE));
            }
          } else if (capSq === this.epSquare) {
            const capPawn = us === 'w' ? BP : WP;
            moves.push(encodeMove(sq, capSq, p, capPawn, 0, FLAG_EP));
          }
        }
      } else if (p === knight) {
        for (let i = 0; i < 8; i++) {
          const nr = r + KNIGHT_OFFSETS[i][0];
          const nf = f + KNIGHT_OFFSETS[i][1];
          if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
          const to = (nr << 3) | nf;
          const target = this.board[to];
          if (target === EMPTY) {
            if (!capturesOnly) moves.push(encodeMove(sq, to, p));
          } else if (isThem(target)) {
            moves.push(encodeMove(sq, to, p, target));
          }
        }
      } else if (p === bishop || p === rook || p === queen) {
        const dirs = p === bishop ? BISHOP_DIRS : p === rook ? ROOK_DIRS : QUEEN_DIRS;
        for (let d = 0; d < dirs.length; d++) {
          const dr = dirs[d][0];
          const df = dirs[d][1];
          let nr = r + dr;
          let nf = f + df;
          while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
            const to = (nr << 3) | nf;
            const target = this.board[to];
            if (target === EMPTY) {
              if (!capturesOnly) moves.push(encodeMove(sq, to, p));
            } else {
              if (isThem(target)) {
                moves.push(encodeMove(sq, to, p, target));
              }
              break;
            }
            nr += dr;
            nf += df;
          }
        }
      } else if (p === king) {
        for (let i = 0; i < 8; i++) {
          const nr = r + KING_OFFSETS[i][0];
          const nf = f + KING_OFFSETS[i][1];
          if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
          const to = (nr << 3) | nf;
          const target = this.board[to];
          if (target === EMPTY) {
            if (!capturesOnly) moves.push(encodeMove(sq, to, p));
          } else if (isThem(target)) {
            moves.push(encodeMove(sq, to, p, target));
          }
        }

        // Castling
        if (!capturesOnly) {
          const enemy: Color = us === 'w' ? 'b' : 'w';
          if (us === 'w' && sq === 60) {
            if (
              (this.castling & WK_CASTLE) &&
              this.board[61] === EMPTY &&
              this.board[62] === EMPTY &&
              this.board[63] === WR &&
              !this.isSquareAttacked(60, enemy) &&
              !this.isSquareAttacked(61, enemy) &&
              !this.isSquareAttacked(62, enemy)
            ) {
              moves.push(encodeMove(60, 62, WK, EMPTY, 0, FLAG_CASTLE_K));
            }
            if (
              (this.castling & WQ_CASTLE) &&
              this.board[59] === EMPTY &&
              this.board[58] === EMPTY &&
              this.board[57] === EMPTY &&
              this.board[56] === WR &&
              !this.isSquareAttacked(60, enemy) &&
              !this.isSquareAttacked(59, enemy) &&
              !this.isSquareAttacked(58, enemy)
            ) {
              moves.push(encodeMove(60, 58, WK, EMPTY, 0, FLAG_CASTLE_Q));
            }
          } else if (us === 'b' && sq === 4) {
            if (
              (this.castling & BK_CASTLE) &&
              this.board[5] === EMPTY &&
              this.board[6] === EMPTY &&
              this.board[7] === BR &&
              !this.isSquareAttacked(4, enemy) &&
              !this.isSquareAttacked(5, enemy) &&
              !this.isSquareAttacked(6, enemy)
            ) {
              moves.push(encodeMove(4, 6, BK, EMPTY, 0, FLAG_CASTLE_K));
            }
            if (
              (this.castling & BQ_CASTLE) &&
              this.board[3] === EMPTY &&
              this.board[2] === EMPTY &&
              this.board[1] === EMPTY &&
              this.board[0] === BR &&
              !this.isSquareAttacked(4, enemy) &&
              !this.isSquareAttacked(3, enemy) &&
              !this.isSquareAttacked(2, enemy)
            ) {
              moves.push(encodeMove(4, 2, BK, EMPTY, 0, FLAG_CASTLE_Q));
            }
          }
        }
      }
    }

    return moves;
  }

  public generateLegalMoves(): number[] {
    const pseudo = this.generatePseudoLegalMoves(false);
    const legal: number[] = [];
    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      if (this.makeMove(m)) {
        legal.push(m);
        this.undoMove();
      }
    }
    return legal;
  }

  public makeMove(move: number): boolean {
    const from = moveFrom(move);
    const to = moveTo(move);
    const piece = movePiece(move);
    const captured = moveCaptured(move);
    const promo = movePromotion(move);
    const flags = moveFlags(move);

    this.undoStack.push({
      move,
      castling: this.castling,
      epSquare: this.epSquare,
      halfmoveClock: this.halfmoveClock,
      hashHi: this.hashHi,
      hashLo: this.hashLo,
      kingSqW: this.kingSq[0],
      kingSqB: this.kingSq[1],
    });

    let hi = this.hashHi;
    let lo = this.hashLo;

    // Remove old EP hash
    if (this.epSquare !== -1) {
      const f = this.epSquare & 7;
      hi ^= EP_FILE_HASH_HI[f];
      lo ^= EP_FILE_HASH_LO[f];
    }

    // Remove old castling hash
    hi ^= CASTLE_HASH_HI[this.castling];
    lo ^= CASTLE_HASH_LO[this.castling];

    // Remove moving piece from `from`
    this.board[from] = EMPTY;
    hi ^= PIECE_HASH_HI[piece * 64 + from];
    lo ^= PIECE_HASH_LO[piece * 64 + from];

    // Handle capture
    if (captured !== EMPTY) {
      if (flags === FLAG_EP) {
        const capSq = this.turn === 'w' ? to + 8 : to - 8;
        this.board[capSq] = EMPTY;
        hi ^= PIECE_HASH_HI[captured * 64 + capSq];
        lo ^= PIECE_HASH_LO[captured * 64 + capSq];
      } else {
        hi ^= PIECE_HASH_HI[captured * 64 + to];
        lo ^= PIECE_HASH_LO[captured * 64 + to];
      }
    }

    // Place moving/promoted piece on `to`
    const placedPiece = promo !== 0 ? promo : piece;
    this.board[to] = placedPiece;
    hi ^= PIECE_HASH_HI[placedPiece * 64 + to];
    lo ^= PIECE_HASH_LO[placedPiece * 64 + to];

    // Update king position
    if (piece === WK) this.kingSq[0] = to;
    else if (piece === BK) this.kingSq[1] = to;

    // Move rook on castling
    if (flags === FLAG_CASTLE_K) {
      if (this.turn === 'w') {
        this.board[63] = EMPTY;
        this.board[61] = WR;
        hi ^= PIECE_HASH_HI[WR * 64 + 63] ^ PIECE_HASH_HI[WR * 64 + 61];
        lo ^= PIECE_HASH_LO[WR * 64 + 63] ^ PIECE_HASH_LO[WR * 64 + 61];
      } else {
        this.board[7] = EMPTY;
        this.board[5] = BR;
        hi ^= PIECE_HASH_HI[BR * 64 + 7] ^ PIECE_HASH_HI[BR * 64 + 5];
        lo ^= PIECE_HASH_LO[BR * 64 + 7] ^ PIECE_HASH_LO[BR * 64 + 5];
      }
    } else if (flags === FLAG_CASTLE_Q) {
      if (this.turn === 'w') {
        this.board[56] = EMPTY;
        this.board[59] = WR;
        hi ^= PIECE_HASH_HI[WR * 64 + 56] ^ PIECE_HASH_HI[WR * 64 + 59];
        lo ^= PIECE_HASH_LO[WR * 64 + 56] ^ PIECE_HASH_LO[WR * 64 + 59];
      } else {
        this.board[0] = EMPTY;
        this.board[3] = BR;
        hi ^= PIECE_HASH_HI[BR * 64 + 0] ^ PIECE_HASH_HI[BR * 64 + 3];
        lo ^= PIECE_HASH_LO[BR * 64 + 0] ^ PIECE_HASH_LO[BR * 64 + 3];
      }
    }

    // Update castling rights
    this.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
    hi ^= CASTLE_HASH_HI[this.castling];
    lo ^= CASTLE_HASH_LO[this.castling];

    // Update en passant square
    if (flags === FLAG_DOUBLE_PUSH) {
      this.epSquare = this.turn === 'w' ? to + 8 : to - 8;
      const f = this.epSquare & 7;
      hi ^= EP_FILE_HASH_HI[f];
      lo ^= EP_FILE_HASH_LO[f];
    } else {
      this.epSquare = -1;
    }

    // Halfmove & fullmove clocks
    if (piece === WP || piece === BP || captured !== EMPTY) {
      this.halfmoveClock = 0;
    } else {
      this.halfmoveClock++;
    }
    if (this.turn === 'b') {
      this.fullmoveNumber++;
    }

    const mover = this.turn;
    this.turn = mover === 'w' ? 'b' : 'w';
    hi ^= TURN_HASH_HI;
    lo ^= TURN_HASH_LO;

    this.hashHi = hi >>> 0;
    this.hashLo = lo >>> 0;

    // Verify mover's king is not left in check
    if (this.inCheck(mover)) {
      this.positionKeys.push(''); // placeholder so undoMove pops cleanly
      this.undoMove();
      return false;
    }

    this.positionKeys.push(this.hashKey());
    return true;
  }

  public undoMove(): void {
    const entry = this.undoStack.pop();
    if (!entry) return;

    this.positionKeys.pop();

    const move = entry.move;
    const from = moveFrom(move);
    const to = moveTo(move);
    const piece = movePiece(move);
    const captured = moveCaptured(move);
    const flags = moveFlags(move);

    this.turn = this.turn === 'w' ? 'b' : 'w';
    if (this.turn === 'b') {
      this.fullmoveNumber--;
    }

    this.castling = entry.castling;
    this.epSquare = entry.epSquare;
    this.halfmoveClock = entry.halfmoveClock;
    this.hashHi = entry.hashHi;
    this.hashLo = entry.hashLo;
    this.kingSq[0] = entry.kingSqW;
    this.kingSq[1] = entry.kingSqB;

    this.board[from] = piece;
    this.board[to] = EMPTY;

    if (captured !== EMPTY) {
      if (flags === FLAG_EP) {
        const capSq = this.turn === 'w' ? to + 8 : to - 8;
        this.board[capSq] = captured;
      } else {
        this.board[to] = captured;
      }
    }

    if (flags === FLAG_CASTLE_K) {
      if (this.turn === 'w') {
        this.board[61] = EMPTY;
        this.board[63] = WR;
      } else {
        this.board[5] = EMPTY;
        this.board[7] = BR;
      }
    } else if (flags === FLAG_CASTLE_Q) {
      if (this.turn === 'w') {
        this.board[59] = EMPTY;
        this.board[56] = WR;
      } else {
        this.board[3] = EMPTY;
        this.board[0] = BR;
      }
    }
  }

  public isThreefoldRepetition(): boolean {
    const current = this.hashKey();
    let count = 0;
    // Only need to inspect back up to halfmoveClock plies
    const limit = Math.max(0, this.positionKeys.length - 1 - this.halfmoveClock);
    for (let i = this.positionKeys.length - 1; i >= limit; i -= 2) {
      if (this.positionKeys[i] === current) {
        count++;
        if (count >= 3) return true;
      }
    }
    return false;
  }

  public isTwofoldRepetition(): boolean {
    const current = this.hashKey();
    const limit = Math.max(0, this.positionKeys.length - 1 - this.halfmoveClock);
    for (let i = this.positionKeys.length - 3; i >= limit; i -= 2) {
      if (this.positionKeys[i] === current) return true;
    }
    return false;
  }

  public isInsufficientMaterial(): boolean {
    let whiteMinorCount = 0;
    let blackMinorCount = 0;
    let whiteBishopColor = -1;
    let blackBishopColor = -1;

    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p === EMPTY || p === WK || p === BK) continue;
      if (p === WP || p === BP || p === WR || p === BR || p === WQ || p === BQ) {
        return false;
      }
      const sqColor = ((sq >> 3) + (sq & 7)) & 1;
      if (p === WN) {
        whiteMinorCount++;
      } else if (p === BN) {
        blackMinorCount++;
      } else if (p === WB) {
        whiteMinorCount++;
        whiteBishopColor = sqColor;
      } else if (p === BB) {
        blackMinorCount++;
        blackBishopColor = sqColor;
      }
      if (whiteMinorCount > 1 || blackMinorCount > 1) return false;
    }

    if (whiteMinorCount === 0 && blackMinorCount === 0) return true;
    if (whiteMinorCount + blackMinorCount === 1) return true;
    if (
      whiteMinorCount === 1 &&
      blackMinorCount === 1 &&
      whiteBishopColor !== -1 &&
      whiteBishopColor === blackBishopColor
    ) {
      return true;
    }
    return false;
  }

  public getGameStatus(): GameStatus {
    const legal = this.generateLegalMoves();
    if (legal.length === 0) {
      return this.inCheck() ? 'checkmate' : 'stalemate';
    }
    if (this.halfmoveClock >= 100) {
      return 'draw_fifty_move';
    }
    if (this.isThreefoldRepetition()) {
      return 'draw_repetition';
    }
    if (this.isInsufficientMaterial()) {
      return 'draw_insufficient';
    }
    return 'playing';
  }

  public moveToUci(move: number): string {
    const from = sqToAlg(moveFrom(move));
    const to = sqToAlg(moveTo(move));
    const promo = pieceToPromotion(movePromotion(move));
    return promo ? `${from}${to}${promo}` : `${from}${to}`;
  }

  public uciToMove(uci: string): number | null {
    if (uci.length < 4) return null;
    const from = algToSq(uci.slice(0, 2));
    const to = algToSq(uci.slice(2, 4));
    const promoChar = uci.length >= 5 ? uci[4].toLowerCase() : '';
    const legal = this.generateLegalMoves();
    for (const m of legal) {
      if (moveFrom(m) === from && moveTo(m) === to) {
        const p = pieceToPromotion(movePromotion(m)) ?? '';
        if (p === promoChar) return m;
      }
    }
    return null;
  }

  public moveToSan(move: number, legalMoves?: number[]): string {
    const flags = moveFlags(move);
    const from = moveFrom(move);
    const to = moveTo(move);
    const piece = movePiece(move);
    const captured = moveCaptured(move);
    const promo = pieceToPromotion(movePromotion(move));

    let san = '';
    if (flags === FLAG_CASTLE_K) {
      san = 'O-O';
    } else if (flags === FLAG_CASTLE_Q) {
      san = 'O-O-O';
    } else {
      const pType = pieceToType(piece);
      if (pType === 'p') {
        if (captured !== EMPTY || flags === FLAG_EP) {
          san += sqToAlg(from)[0] + 'x';
        }
        san += sqToAlg(to);
        if (promo) {
          san += '=' + promo.toUpperCase();
        }
      } else {
        san += pType.toUpperCase();
        // Disambiguation
        const candidates = (legalMoves ?? this.generateLegalMoves()).filter(
          (m) => m !== move && movePiece(m) === piece && moveTo(m) === to,
        );
        if (candidates.length > 0) {
          const fromFile = from & 7;
          const fromRank = from >> 3;
          const sameFile = candidates.some((c) => (moveFrom(c) & 7) === fromFile);
          const sameRank = candidates.some((c) => (moveFrom(c) >> 3) === fromRank);
          const fromAlg = sqToAlg(from);
          if (!sameFile) {
            san += fromAlg[0];
          } else if (!sameRank) {
            san += fromAlg[1];
          } else {
            san += fromAlg;
          }
        }
        if (captured !== EMPTY) {
          san += 'x';
        }
        san += sqToAlg(to);
      }
    }

    // Check / Checkmate suffix
    if (this.makeMove(move)) {
      if (this.inCheck()) {
        const oppMoves = this.generateLegalMoves();
        san += oppMoves.length === 0 ? '#' : '+';
      }
      this.undoMove();
    }

    return san;
  }

  public getMaterialBalance(): { whiteCp: number; blackCp: number; capturedByWhite: string[]; capturedByBlack: string[] } {
    const startCounts: Record<number, number> = {
      [WP]: 8, [WN]: 2, [WB]: 2, [WR]: 2, [WQ]: 1,
      [BP]: 8, [BN]: 2, [BB]: 2, [BR]: 2, [BQ]: 1,
    };
    const currentCounts: Record<number, number> = {};
    let whiteCp = 0;
    let blackCp = 0;
    const values: Record<number, number> = {
      [WP]: 100, [WN]: 300, [WB]: 300, [WR]: 500, [WQ]: 900,
      [BP]: 100, [BN]: 300, [BB]: 300, [BR]: 500, [BQ]: 900,
    };

    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p === EMPTY || p === WK || p === BK) continue;
      currentCounts[p] = (currentCounts[p] ?? 0) + 1;
      if (isWhitePiece(p)) whiteCp += values[p] ?? 0;
      else blackCp += values[p] ?? 0;
    }

    const capturedByWhite: string[] = [];
    const capturedByBlack: string[] = [];
    for (const p of [BQ, BR, BB, BN, BP]) {
      const missing = Math.max(0, (startCounts[p] ?? 0) - (currentCounts[p] ?? 0));
      for (let i = 0; i < missing; i++) capturedByWhite.push(pieceToType(p));
    }
    for (const p of [WQ, WR, WB, WN, WP]) {
      const missing = Math.max(0, (startCounts[p] ?? 0) - (currentCounts[p] ?? 0));
      for (let i = 0; i < missing; i++) capturedByBlack.push(pieceToType(p));
    }

    return { whiteCp, blackCp, capturedByWhite, capturedByBlack };
  }

  public perft(depth: number): number {
    if (depth === 0) return 1;
    const moves = this.generatePseudoLegalMoves(false);
    let nodes = 0;
    for (let i = 0; i < moves.length; i++) {
      if (this.makeMove(moves[i])) {
        nodes += this.perft(depth - 1);
        this.undoMove();
      }
    }
    return nodes;
  }

  public static pieceLabel(p: number): string {
    switch (pieceToType(p)) {
      case 'p': return 'pawn';
      case 'n': return 'knight';
      case 'b': return 'bishop';
      case 'r': return 'rook';
      case 'q': return 'queen';
      case 'k': return 'king';
    }
  }

  public static colorLabel(c: Color): string {
    return c === 'w' ? 'White' : 'Black';
  }

  public getPieceColorAt(sq: number): Color | null {
    return pieceColor(this.board[sq]);
  }
}
