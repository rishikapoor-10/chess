import type { Color, PieceType, PromotionPiece } from '../schemas.ts';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const EMPTY = 0;
export const WP = 1;
export const WN = 2;
export const WB = 3;
export const WR = 4;
export const WQ = 5;
export const WK = 6;
export const BP = 7;
export const BN = 8;
export const BB = 9;
export const BR = 10;
export const BQ = 11;
export const BK = 12;

export const WK_CASTLE = 1;
export const WQ_CASTLE = 2;
export const BK_CASTLE = 4;
export const BQ_CASTLE = 8;

export const FLAG_NONE = 0;
export const FLAG_DOUBLE_PUSH = 1;
export const FLAG_EP = 2;
export const FLAG_CASTLE_K = 4;
export const FLAG_CASTLE_Q = 8;

export function encodeMove(
  from: number,
  to: number,
  piece: number,
  captured = 0,
  promotion = 0,
  flags = 0,
): number {
  return (
    (from & 0x3f) |
    ((to & 0x3f) << 6) |
    ((piece & 0xf) << 12) |
    ((captured & 0xf) << 16) |
    ((promotion & 0xf) << 20) |
    ((flags & 0xf) << 24)
  );
}

export function moveFrom(m: number): number {
  return m & 0x3f;
}

export function moveTo(m: number): number {
  return (m >>> 6) & 0x3f;
}

export function movePiece(m: number): number {
  return (m >>> 12) & 0xf;
}

export function moveCaptured(m: number): number {
  return (m >>> 16) & 0xf;
}

export function movePromotion(m: number): number {
  return (m >>> 20) & 0xf;
}

export function moveFlags(m: number): number {
  return (m >>> 24) & 0xf;
}

export function pieceColor(piece: number): Color | null {
  if (piece === EMPTY) return null;
  return piece <= WK ? 'w' : 'b';
}

export function isWhitePiece(piece: number): boolean {
  return piece >= WP && piece <= WK;
}

export function isBlackPiece(piece: number): boolean {
  return piece >= BP && piece <= BK;
}

export function pieceToType(piece: number): PieceType {
  switch (piece) {
    case WP:
    case BP:
      return 'p';
    case WN:
    case BN:
      return 'n';
    case WB:
    case BB:
      return 'b';
    case WR:
    case BR:
      return 'r';
    case WQ:
    case BQ:
      return 'q';
    case WK:
    case BK:
      return 'k';
    default:
      return 'p';
  }
}

export function typeToPiece(type: PieceType, color: Color): number {
  const offset = color === 'w' ? 0 : 6;
  switch (type) {
    case 'p':
      return WP + offset;
    case 'n':
      return WN + offset;
    case 'b':
      return WB + offset;
    case 'r':
      return WR + offset;
    case 'q':
      return WQ + offset;
    case 'k':
      return WK + offset;
  }
}

export function pieceToPromotion(piece: number): PromotionPiece | undefined {
  switch (piece) {
    case WQ:
    case BQ:
      return 'q';
    case WR:
    case BR:
      return 'r';
    case WB:
    case BB:
      return 'b';
    case WN:
    case BN:
      return 'n';
    default:
      return undefined;
  }
}

export function pieceToFenChar(piece: number): string {
  const chars = ['', 'P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k'];
  return chars[piece] ?? '';
}

export function fenCharToPiece(ch: string): number {
  switch (ch) {
    case 'P': return WP;
    case 'N': return WN;
    case 'B': return WB;
    case 'R': return WR;
    case 'Q': return WQ;
    case 'K': return WK;
    case 'p': return BP;
    case 'n': return BN;
    case 'b': return BB;
    case 'r': return BR;
    case 'q': return BQ;
    case 'k': return BK;
    default: return EMPTY;
  }
}

export function sqToAlg(sq: number): string {
  const file = sq & 7;
  const rank = sq >> 3;
  return String.fromCharCode(97 + file) + String(8 - rank);
}

export function algToSq(alg: string): number {
  if (alg.length !== 2) return -1;
  const file = alg.charCodeAt(0) - 97;
  const rank = 8 - (alg.charCodeAt(1) - 48);
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return -1;
  return (rank << 3) | file;
}

export const PIECE_VALUES_CP: Record<number, number> = {
  [EMPTY]: 0,
  [WP]: 100,
  [WN]: 320,
  [WB]: 330,
  [WR]: 500,
  [WQ]: 900,
  [WK]: 20000,
  [BP]: 100,
  [BN]: 320,
  [BB]: 330,
  [BR]: 500,
  [BQ]: 900,
  [BK]: 20000,
};
