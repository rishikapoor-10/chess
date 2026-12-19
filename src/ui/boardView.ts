import { ChessBoard } from '../engine/chess.ts';
import {
  EMPTY,
  moveFrom,
  movePromotion,
  moveTo,
  pieceToPromotion,
  typeToPiece,
} from '../engine/types.ts';
import type { Color, PromotionPiece } from '../schemas.ts';
import { getPieceSvg } from './pieces.ts';

export interface BoardArrow {
  from: number;
  to: number;
  kind: 'best' | 'played';
}

export interface BoardRenderState {
  board: ChessBoard;
  flipped: boolean;
  interactive: boolean;
  playerColor: Color;
  selectedSq: number | null;
  legalTargets: Map<number, number[]>; // toSq -> matching encoded moves
  lastMove: { from: number; to: number } | null;
  bestHighlightSquares?: [number, number] | null;
  arrows: BoardArrow[];
  showCoordinates: boolean;
}

export interface BoardCallbacks {
  onSelectSquare: (sq: number) => void;
  onAttemptMove: (fromSq: number, toSq: number, promotion?: PromotionPiece) => void;
}

export class BoardView {
  private boardEl: HTMLElement;
  private arrowsEl: SVGSVGElement;
  private promoModalEl: HTMLElement;
  private promoChoicesEl: HTMLElement;
  private callbacks: BoardCallbacks;

  private lastState: BoardRenderState | null = null;
  private draggingFromSq: number | null = null;
  private dragGhostEl: HTMLElement | null = null;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;

  constructor(
    boardEl: HTMLElement,
    arrowsEl: SVGSVGElement,
    promoModalEl: HTMLElement,
    promoChoicesEl: HTMLElement,
    callbacks: BoardCallbacks,
  ) {
    this.boardEl = boardEl;
    this.arrowsEl = arrowsEl;
    this.promoModalEl = promoModalEl;
    this.promoChoicesEl = promoChoicesEl;
    this.callbacks = callbacks;

    this.bindPointerEvents();
  }

  private bindPointerEvents(): void {
    this.boardEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 || !this.lastState?.interactive) return;
      const sqEl = (e.target as HTMLElement).closest<HTMLElement>('[data-sq]');
      if (!sqEl) return;
      const sq = Number(sqEl.dataset.sq);
      const piece = this.lastState.board.board[sq];
      const pColor = this.lastState.board.getPieceColorAt(sq);

      // Start dragging if clicking our own piece when it's our turn
      if (
        piece !== EMPTY &&
        pColor === this.lastState.board.turn &&
        pColor === this.lastState.playerColor
      ) {
        this.draggingFromSq = sq;
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        this.dragMoved = false;

        // Immediately select so legal move dots show while dragging
        this.callbacks.onSelectSquare(sq);
      } else {
        // Clicking an empty square or opponent piece -> click-to-move target
        this.callbacks.onSelectSquare(sq);
      }
    });

    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (this.draggingFromSq === null || !this.lastState) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (!this.dragMoved && Math.hypot(dx, dy) > 6) {
        this.dragMoved = true;
        this.createDragGhost(this.draggingFromSq, e.clientX, e.clientY);
      }
      if (this.dragMoved && this.dragGhostEl) {
        this.dragGhostEl.style.left = `${e.clientX}px`;
        this.dragGhostEl.style.top = `${e.clientY}px`;
      }
    });

    window.addEventListener('pointerup', (e: PointerEvent) => {
      if (this.draggingFromSq === null) return;
      const fromSq = this.draggingFromSq;
      const wasDragged = this.dragMoved;

      this.cleanupDrag();

      if (wasDragged && this.lastState?.interactive) {
        const rect = this.boardEl.getBoundingClientRect();
        if (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        ) {
          const col = Math.floor(((e.clientX - rect.left) / rect.width) * 8);
          const row = Math.floor(((e.clientY - rect.top) / rect.height) * 8);
          const r = this.lastState.flipped ? 7 - row : row;
          const f = this.lastState.flipped ? 7 - col : col;
          const toSq = (r << 3) | f;
          if (toSq !== fromSq && this.lastState.legalTargets.has(toSq)) {
            this.callbacks.onAttemptMove(fromSq, toSq);
          }
        }
      }
    });
  }

  private createDragGhost(sq: number, x: number, y: number): void {
    if (!this.lastState) return;
    const piece = this.lastState.board.board[sq];
    if (piece === EMPTY) return;
    const rect = this.boardEl.getBoundingClientRect();
    const sqSize = rect.width / 8;

    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.style.width = `${sqSize * 0.92}px`;
    ghost.style.height = `${sqSize * 0.92}px`;
    ghost.style.left = `${x}px`;
    ghost.style.top = `${y}px`;
    ghost.innerHTML = getPieceSvg(piece);
    document.body.appendChild(ghost);
    this.dragGhostEl = ghost;

    // Dim the original square piece slightly
    const orig = this.boardEl.querySelector<HTMLElement>(`[data-sq="${sq}"] .piece-el`);
    if (orig) orig.style.opacity = '0.25';
  }

  private cleanupDrag(): void {
    if (this.dragGhostEl) {
      this.dragGhostEl.remove();
      this.dragGhostEl = null;
    }
    if (this.draggingFromSq !== null) {
      const orig = this.boardEl.querySelector<HTMLElement>(
        `[data-sq="${this.draggingFromSq}"] .piece-el`,
      );
      if (orig) orig.style.opacity = '1';
    }
    this.draggingFromSq = null;
    this.dragMoved = false;
  }

  public render(state: BoardRenderState): void {
    this.lastState = state;
    const {
      board,
      flipped,
      selectedSq,
      legalTargets,
      lastMove,
      bestHighlightSquares,
      arrows,
      showCoordinates,
    } = state;

    const inCheck = board.inCheck();
    const checkedKingSq = inCheck
      ? board.turn === 'w'
        ? board.kingSq[0]
        : board.kingSq[1]
      : -1;

    const fragment = document.createDocumentFragment();

    for (let visualRow = 0; visualRow < 8; visualRow++) {
      for (let visualCol = 0; visualCol < 8; visualCol++) {
        const r = flipped ? 7 - visualRow : visualRow;
        const f = flipped ? 7 - visualCol : visualCol;
        const sq = (r << 3) | f;
        const isLight = ((r + f) & 1) === 0;

        const sqDiv = document.createElement('div');
        sqDiv.dataset.sq = String(sq);
        sqDiv.className = `square ${isLight ? 'square-light' : 'square-dark'}`;
        sqDiv.setAttribute('role', 'gridcell');

        if (lastMove && (sq === lastMove.from || sq === lastMove.to)) {
          sqDiv.classList.add('square-last');
        }
        if (bestHighlightSquares && (sq === bestHighlightSquares[0] || sq === bestHighlightSquares[1])) {
          sqDiv.classList.add('square-best-highlight');
        }
        if (selectedSq === sq) {
          sqDiv.classList.add('square-selected');
        }
        if (sq === checkedKingSq) {
          sqDiv.classList.add('square-check');
        }

        // Coordinates along left rank and bottom file
        if (showCoordinates) {
          if (visualCol === 0) {
            const rankSpan = document.createElement('span');
            rankSpan.className = 'coord-rank';
            rankSpan.textContent = String(8 - r);
            sqDiv.appendChild(rankSpan);
          }
          if (visualRow === 7) {
            const fileSpan = document.createElement('span');
            fileSpan.className = 'coord-file';
            fileSpan.textContent = String.fromCharCode(97 + f);
            sqDiv.appendChild(fileSpan);
          }
        }

        const piece = board.board[sq];

        // Legal destination indicator
        if (legalTargets.has(sq)) {
          const hint = document.createElement('div');
          hint.className = piece === EMPTY ? 'legal-dot' : 'legal-ring';
          sqDiv.appendChild(hint);
        }

        if (piece !== EMPTY) {
          const pieceDiv = document.createElement('div');
          pieceDiv.className = 'piece-el';
          if (this.dragMoved && this.draggingFromSq === sq) {
            pieceDiv.style.opacity = '0.25';
          }
          pieceDiv.innerHTML = getPieceSvg(piece);
          sqDiv.appendChild(pieceDiv);
        }

        fragment.appendChild(sqDiv);
      }
    }

    this.boardEl.replaceChildren(fragment);
    this.renderArrows(arrows, flipped);
  }

  private renderArrows(arrows: BoardArrow[], flipped: boolean): void {
    // Preserve <defs>
    const defs = this.arrowsEl.querySelector('defs');
    this.arrowsEl.replaceChildren(...(defs ? [defs] : []));

    for (const arrow of arrows) {
      if (arrow.from === arrow.to) continue;
      const fromCenter = this.squareCenterSvg(arrow.from, flipped);
      const toCenter = this.squareCenterSvg(arrow.to, flipped);

      const dx = toCenter.x - fromCenter.x;
      const dy = toCenter.y - fromCenter.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      // Shorten start & end slightly so arrowhead sits cleanly inside target square
      const startOffset = 18;
      const endOffset = 26;
      const ux = dx / len;
      const uy = dy / len;

      const x1 = fromCenter.x + ux * startOffset;
      const y1 = fromCenter.y + uy * startOffset;
      const x2 = toCenter.x - ux * endOffset;
      const y2 = toCenter.y - uy * endOffset;

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2));
      line.setAttribute('y2', String(y2));
      line.setAttribute('stroke-linecap', 'round');

      if (arrow.kind === 'best') {
        line.setAttribute('stroke', '#10b981');
        line.setAttribute('stroke-width', '14');
        line.setAttribute('stroke-opacity', '0.88');
        line.setAttribute('marker-end', 'url(#arrow-best-head)');
      } else {
        line.setAttribute('stroke', '#f59e0b');
        line.setAttribute('stroke-width', '11');
        line.setAttribute('stroke-opacity', '0.78');
        line.setAttribute('stroke-dasharray', '16 12');
        line.setAttribute('marker-end', 'url(#arrow-played-head)');
      }

      this.arrowsEl.appendChild(line);
    }
  }

  private squareCenterSvg(sq: number, flipped: boolean): { x: number; y: number } {
    const r = sq >> 3;
    const f = sq & 7;
    const visualRow = flipped ? 7 - r : r;
    const visualCol = flipped ? 7 - f : f;
    return {
      x: visualCol * 100 + 50,
      y: visualRow * 100 + 50,
    };
  }

  public showPromotionPicker(color: Color): Promise<PromotionPiece | null> {
    return new Promise((resolve) => {
      const options: PromotionPiece[] = ['q', 'r', 'b', 'n'];
      this.promoChoicesEl.replaceChildren();

      const cleanup = () => {
        this.promoModalEl.classList.add('hidden');
        this.promoModalEl.removeEventListener('click', backdropHandler);
      };

      const backdropHandler = (e: MouseEvent) => {
        if (e.target === this.promoModalEl) {
          cleanup();
          resolve(null);
        }
      };

      this.promoModalEl.addEventListener('click', backdropHandler);

      for (const promo of options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          'w-14 h-14 rounded-xl bg-stone-800 hover:bg-stone-700 border border-stone-600 flex items-center justify-center p-1.5 transition cursor-pointer';
        btn.innerHTML = getPieceSvg(typeToPiece(promo, color));
        btn.addEventListener('click', () => {
          cleanup();
          resolve(promo);
        });
        this.promoChoicesEl.appendChild(btn);
      }

      this.promoModalEl.classList.remove('hidden');
    });
  }
}

export function buildLegalTargetsMap(legalMoves: number[], fromSq: number | null): Map<number, number[]> {
  const map = new Map<number, number[]>();
  if (fromSq === null) return map;
  for (const m of legalMoves) {
    if (moveFrom(m) === fromSq) {
      const to = moveTo(m);
      const list = map.get(to) ?? [];
      list.push(m);
      map.set(to, list);
    }
  }
  return map;
}

export function isPromotionMoveList(moves: number[]): boolean {
  return moves.some((m) => pieceToPromotion(movePromotion(m)) !== undefined);
}
