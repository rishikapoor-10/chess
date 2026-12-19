import './styles.css';
import { ChessBoard } from './engine/chess.ts';
import {
  moveCaptured,
  moveFlags,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  pieceToPromotion,
  pieceToType,
  sqToAlg,
  START_FEN,
  FLAG_CASTLE_K,
  FLAG_CASTLE_Q,
  FLAG_EP,
} from './engine/types.ts';
import {
  type Color,
  DIFFICULTY_PRESETS,
  type DifficultyId,
  DifficultyIdSchema,
  type GameSettings,
  GameSettingsSchema,
  type GameStatus,
  type MoveRecord,
  type PlayerColorPreference,
  type PostGameSummary,
  type PromotionPiece,
  type SavedGameState,
  SavedGameStateSchema,
} from './schemas.ts';
import {
  type BoardArrow,
  BoardView,
  buildLegalTargetsMap,
  isPromotionMoveList,
} from './ui/boardView.ts';
import { CoachPanel, evalToWhiteBarPct, formatEvalLabel } from './ui/coachPanel.ts';
import { PIECE_UNICODE_CAPTURED } from './ui/pieces.ts';
import { soundManager } from './ui/sound.ts';

const STORAGE_KEY = 'grandmaster_studio_state_v1';

interface AppState {
  settings: GameSettings;
  playerColor: Color;
  board: ChessBoard;
  moves: MoveRecord[];
  status: GameStatus;
  winner: Color | null;
  selectedSq: number | null;
  viewPly: number; // 0..moves.length
  flipped: boolean;
  isAiThinking: boolean;
  isAnalyzing: boolean;
  analysis: PostGameSummary | null;
  previewBestMove: boolean;
  activeTab: 'play' | 'coach';
  liveEvalWhiteCp: number;
}

class ChessApp {
  private state: AppState;
  private boardView: BoardView;
  private coachPanel: CoachPanel;
  private worker: Worker;
  private pendingWorkerReqId = '';

  // DOM references
  private quickDiffSelect = document.getElementById('quick-difficulty') as HTMLSelectElement;
  private moveListEl = document.getElementById('move-list')!;
  private moveCountEl = document.getElementById('move-count-label')!;
  private navPlyLabelEl = document.getElementById('nav-ply-label')!;
  private turnIndicatorEl = document.getElementById('turn-indicator')!;
  private headerStatusEl = document.getElementById('header-status-pill')!;
  private topThinkingEl = document.getElementById('top-thinking')!;
  private evalBarContainer = document.getElementById('eval-bar-container')!;
  private evalBarWhite = document.getElementById('eval-bar-white')!;
  private evalBarLabel = document.getElementById('eval-bar-label')!;

  private gameOverBanner = document.getElementById('game-over-banner')!;
  private gameOverTag = document.getElementById('game-over-tag')!;
  private gameOverTitle = document.getElementById('game-over-title')!;
  private gameOverSubtitle = document.getElementById('game-over-subtitle')!;
  private analysisTriggerArea = document.getElementById('analysis-trigger-area')!;
  private analysisProgressArea = document.getElementById('analysis-progress-area')!;
  private analysisProgressBar = document.getElementById('analysis-progress-bar')!;
  private analysisProgressText = document.getElementById('analysis-progress-text')!;
  private coachTabBadge = document.getElementById('coach-tab-badge')!;
  private btnCoachAnalyzeNow = document.getElementById('btn-coach-analyze-now')!;

  private newGameModal = document.getElementById('new-game-modal')!;
  private newGameForm = document.getElementById('new-game-form') as HTMLFormElement;
  private difficultyCardsEl = document.getElementById('difficulty-cards')!;
  private selectedModalDifficulty: DifficultyId = 'club';

  constructor() {
    this.worker = new Worker(new URL('./engine/worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (e) => this.handleWorkerMessage(e.data);

    this.state = this.loadInitialState();
    soundManager.enabled = this.state.settings.soundEnabled;

    this.boardView = new BoardView(
      document.getElementById('chessboard')!,
      document.getElementById('board-arrows') as unknown as SVGSVGElement,
      document.getElementById('promotion-modal')!,
      document.getElementById('promotion-choices')!,
      {
        onSelectSquare: (sq) => this.handleSquareClick(sq),
        onAttemptMove: (from, to, promo) => void this.attemptPlayerMove(from, to, promo),
      },
    );

    this.coachPanel = new CoachPanel({
      onJumpToPly: (ply) => this.jumpToPly(ply),
      onTogglePreviewBest: () => {
        this.state.previewBestMove = !this.state.previewBestMove;
        this.renderAll();
      },
    });

    this.populateDifficultyControls();
    this.bindUiEvents();
    this.renderAll();

    // If game is in progress and it's AI's turn (e.g., player chose Black on reload), trigger AI
    if (this.state.status === 'playing' && this.state.board.turn !== this.state.playerColor) {
      this.requestAiMove();
    }
  }

  private loadInitialState(): AppState {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = SavedGameStateSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          const saved = parsed.data;
          const board = ChessBoard.fromFen(saved.initialFen);
          for (const m of saved.moves) {
            const internal = board.uciToMove(m.uci);
            if (internal === null || !board.makeMove(internal)) {
              throw new Error('Corrupt saved move sequence');
            }
          }
          return {
            settings: saved.settings,
            playerColor: saved.playerColor,
            board,
            moves: saved.moves,
            status: saved.status,
            winner: saved.winner,
            selectedSq: null,
            viewPly: saved.moves.length,
            flipped: saved.playerColor === 'b',
            isAiThinking: false,
            isAnalyzing: false,
            analysis: saved.analysis ?? null,
            previewBestMove: false,
            activeTab: saved.analysis ? 'coach' : 'play',
            liveEvalWhiteCp: 0,
          };
        }
      }
    } catch {
      // Fall through to clean state
    }

    const defaultSettings = GameSettingsSchema.parse({});
    return {
      settings: defaultSettings,
      playerColor: 'w',
      board: ChessBoard.fromFen(START_FEN),
      moves: [],
      status: 'playing',
      winner: null,
      selectedSq: null,
      viewPly: 0,
      flipped: false,
      isAiThinking: false,
      isAnalyzing: false,
      analysis: null,
      previewBestMove: false,
      activeTab: 'play',
      liveEvalWhiteCp: 0,
    };
  }

  private persistState(): void {
    const payload: SavedGameState = {
      version: 1,
      settings: this.state.settings,
      playerColor: this.state.playerColor,
      status: this.state.status,
      winner: this.state.winner,
      moves: this.state.moves,
      initialFen: START_FEN,
      currentFen: this.state.board.toFen(),
      analysis: this.state.analysis,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  private populateDifficultyControls(): void {
    this.quickDiffSelect.replaceChildren();
    this.difficultyCardsEl.replaceChildren();
    this.selectedModalDifficulty = this.state.settings.difficulty;

    for (const preset of Object.values(DIFFICULTY_PRESETS)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = `${preset.label} (${preset.elo})`;
      if (preset.id === this.state.settings.difficulty) opt.selected = true;
      this.quickDiffSelect.appendChild(opt);

      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.diffId = preset.id;
      card.className = `difficulty-option text-left ${
        preset.id === this.selectedModalDifficulty ? 'difficulty-option-selected' : ''
      }`;
      card.innerHTML = `
        <div>
          <div class="text-sm font-semibold text-stone-100">${preset.label}</div>
          <div class="text-xs text-stone-400">${preset.tagline}</div>
        </div>
        <span class="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-stone-800 text-emerald-300 border border-stone-700 shrink-0">
          ${preset.elo}
        </span>
      `;
      card.addEventListener('click', () => {
        this.selectedModalDifficulty = preset.id;
        this.difficultyCardsEl.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('difficulty-option-selected', b.dataset.diffId === preset.id);
        });
      });
      this.difficultyCardsEl.appendChild(card);
    }
  }

  private bindUiEvents(): void {
    document.getElementById('btn-sound-toggle')!.addEventListener('click', () => {
      this.state.settings.soundEnabled = !this.state.settings.soundEnabled;
      soundManager.enabled = this.state.settings.soundEnabled;
      this.persistState();
      this.renderHeaderAndToggles();
    });

    document.getElementById('btn-flip-board')!.addEventListener('click', () => {
      this.state.flipped = !this.state.flipped;
      this.renderAll();
    });

    document.getElementById('btn-new-game-open')!.addEventListener('click', () => {
      this.openNewGameModal();
    });
    document.getElementById('btn-play-again')!.addEventListener('click', () => {
      this.openNewGameModal();
    });
    document.getElementById('btn-new-game-close')!.addEventListener('click', () => {
      this.newGameModal.classList.add('hidden');
    });
    this.newGameModal.addEventListener('click', (e) => {
      if (e.target === this.newGameModal) this.newGameModal.classList.add('hidden');
    });

    this.newGameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const formData = new FormData(this.newGameForm);
      const pref = (formData.get('playerColor') as PlayerColorPreference) || 'w';
      this.startNewGame(this.selectedModalDifficulty, pref);
      this.newGameModal.classList.add('hidden');
    });

    this.quickDiffSelect.addEventListener('change', () => {
      const parsed = DifficultyIdSchema.safeParse(this.quickDiffSelect.value);
      if (parsed.success) {
        this.state.settings.difficulty = parsed.data;
        this.selectedModalDifficulty = parsed.data;
        this.persistState();
        this.renderPlayerBars();
      }
    });

    document.getElementById('btn-undo')!.addEventListener('click', () => this.undoPlayerMove());
    document.getElementById('btn-resign')!.addEventListener('click', () => this.resignGame());

    // Tabs
    document.getElementById('tab-btn-play')!.addEventListener('click', () => this.switchTab('play'));
    document.getElementById('tab-btn-coach')!.addEventListener('click', () => this.switchTab('coach'));

    // Analysis triggers
    document.getElementById('btn-run-analysis')!.addEventListener('click', () => this.runPostGameAnalysis());
    this.btnCoachAnalyzeNow.addEventListener('click', () => this.runPostGameAnalysis());

    // Navigation buttons (play tab + coach tab)
    const bindNav = (id: string, fn: () => void) =>
      document.getElementById(id)!.addEventListener('click', fn);

    bindNav('nav-first', () => this.jumpToPly(0));
    bindNav('nav-prev', () => this.jumpToPly(this.state.viewPly - 1));
    bindNav('nav-next', () => this.jumpToPly(this.state.viewPly + 1));
    bindNav('nav-last', () => this.jumpToPly(this.state.moves.length));

    bindNav('coach-nav-first', () => this.jumpToPly(1));
    bindNav('coach-nav-prev', () => this.jumpToPly(Math.max(1, this.state.viewPly - 1)));
    bindNav('coach-nav-next', () => this.jumpToPly(this.state.viewPly + 1));
    bindNav('coach-nav-last', () => this.jumpToPly(this.state.moves.length));

    document.getElementById('btn-next-mistake')!.addEventListener('click', () => {
      this.jumpToNextMistake();
    });

    // Toggles
    const evalToggle = document.getElementById('toggle-eval-bar') as HTMLInputElement;
    evalToggle.checked = this.state.settings.showEvalBar;
    evalToggle.addEventListener('change', () => {
      this.state.settings.showEvalBar = evalToggle.checked;
      this.persistState();
      this.renderEvalBar();
    });

    const coordToggle = document.getElementById('toggle-coords') as HTMLInputElement;
    coordToggle.checked = this.state.settings.showCoordinates;
    coordToggle.addEventListener('change', () => {
      this.state.settings.showCoordinates = coordToggle.checked;
      this.persistState();
      this.renderBoard();
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (!this.newGameModal.classList.contains('hidden')) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.jumpToPly(this.state.viewPly - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.jumpToPly(this.state.viewPly + 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        this.jumpToPly(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        this.jumpToPly(this.state.moves.length);
      } else if (e.key.toLowerCase() === 'f') {
        this.state.flipped = !this.state.flipped;
        this.renderAll();
      }
    });
  }

  private openNewGameModal(): void {
    this.selectedModalDifficulty = this.state.settings.difficulty;
    this.difficultyCardsEl.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('difficulty-option-selected', b.dataset.diffId === this.selectedModalDifficulty);
    });
    const prefRadio = this.newGameForm.querySelector<HTMLInputElement>(
      `input[name="playerColor"][value="${this.state.settings.playerPreference}"]`,
    );
    if (prefRadio) prefRadio.checked = true;
    this.newGameModal.classList.remove('hidden');
  }

  private startNewGame(difficulty: DifficultyId, pref: PlayerColorPreference): void {
    this.pendingWorkerReqId = ''; // invalidate any in-flight worker job
    const resolvedColor: Color =
      pref === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : pref;

    this.state.settings.difficulty = difficulty;
    this.state.settings.playerPreference = pref;
    this.state.playerColor = resolvedColor;
    this.state.board = ChessBoard.fromFen(START_FEN);
    this.state.moves = [];
    this.state.status = 'playing';
    this.state.winner = null;
    this.state.selectedSq = null;
    this.state.viewPly = 0;
    this.state.flipped = resolvedColor === 'b';
    this.state.isAiThinking = false;
    this.state.isAnalyzing = false;
    this.state.analysis = null;
    this.state.previewBestMove = false;
    this.state.activeTab = 'play';
    this.state.liveEvalWhiteCp = 0;

    this.quickDiffSelect.value = difficulty;
    this.persistState();
    this.renderAll();

    if (this.state.board.turn !== this.state.playerColor) {
      this.requestAiMove();
    }
  }

  private switchTab(tab: 'play' | 'coach'): void {
    this.state.activeTab = tab;
    if (tab === 'play') {
      this.state.previewBestMove = false;
    }
    this.renderAll();
  }

  private jumpToPly(ply: number): void {
    const clamped = Math.max(0, Math.min(this.state.moves.length, ply));
    this.state.viewPly = clamped;
    this.state.selectedSq = null;
    this.state.previewBestMove = false;
    this.renderAll();
  }

  private jumpToNextMistake(): void {
    const summary = this.state.analysis;
    if (!summary) return;

    const isKeyError = (ply: number) => {
      const m = summary.moves[ply - 1];
      if (!m || m.color !== summary.playerColor) return false;
      return m.quality === 'blunder' || m.quality === 'mistake' || m.quality === 'inaccuracy';
    };

    const total = summary.moves.length;
    for (let offset = 1; offset <= total; offset++) {
      const candidate = ((this.state.viewPly + offset - 1) % total) + 1;
      if (isKeyError(candidate)) {
        this.jumpToPly(candidate);
        return;
      }
    }
  }

  private handleSquareClick(sq: number): void {
    if (
      this.state.status !== 'playing' ||
      this.state.isAiThinking ||
      this.state.viewPly !== this.state.moves.length ||
      this.state.board.turn !== this.state.playerColor
    ) {
      return;
    }

    const clickedColor = this.state.board.getPieceColorAt(sq);
    const legalMoves = this.state.board.generateLegalMoves();

    if (this.state.selectedSq !== null) {
      if (this.state.selectedSq === sq) {
        this.state.selectedSq = null;
        this.renderBoard();
        return;
      }

      const targets = buildLegalTargetsMap(legalMoves, this.state.selectedSq);
      if (targets.has(sq)) {
        void this.attemptPlayerMove(this.state.selectedSq, sq);
        return;
      }
    }

    if (clickedColor === this.state.playerColor) {
      this.state.selectedSq = sq;
    } else {
      this.state.selectedSq = null;
    }
    this.renderBoard();
  }

  private async attemptPlayerMove(
    fromSq: number,
    toSq: number,
    forcedPromo?: PromotionPiece,
  ): Promise<void> {
    if (
      this.state.status !== 'playing' ||
      this.state.isAiThinking ||
      this.state.viewPly !== this.state.moves.length ||
      this.state.board.turn !== this.state.playerColor
    ) {
      return;
    }

    const legalMoves = this.state.board.generateLegalMoves();
    const matching = legalMoves.filter(
      (m) => moveFrom(m) === fromSq && moveTo(m) === toSq,
    );
    if (matching.length === 0) return;

    let chosenMove = matching[0];
    if (isPromotionMoveList(matching)) {
      const promo = forcedPromo ?? (await this.boardView.showPromotionPicker(this.state.playerColor));
      if (!promo) {
        this.state.selectedSq = null;
        this.renderBoard();
        return;
      }
      const promoMatch = matching.find((m) => pieceToPromotion(movePromotion(m)) === promo);
      if (!promoMatch) return;
      chosenMove = promoMatch;
    }

    this.applyMove(chosenMove);

    if (this.state.status === 'playing' && this.state.board.turn !== this.state.playerColor) {
      this.requestAiMove();
    }
  }

  private applyMove(move: number): void {
    const board = this.state.board;
    const legal = board.generateLegalMoves();
    const san = board.moveToSan(move, legal);
    const uci = board.moveToUci(move);
    const fenBefore = board.toFen();
    const from = moveFrom(move);
    const to = moveTo(move);
    const piece = movePiece(move);
    const captured = moveCaptured(move);
    const promo = pieceToPromotion(movePromotion(move));
    const flags = moveFlags(move);
    const color = board.turn;

    board.makeMove(move);
    const fenAfter = board.toFen();
    const status = board.getGameStatus();

    const record: MoveRecord = {
      ply: this.state.moves.length + 1,
      from,
      to,
      fromAlg: sqToAlg(from),
      toAlg: sqToAlg(to),
      uci,
      san,
      color,
      piece: pieceToType(piece),
      captured: captured !== 0 ? pieceToType(captured) : undefined,
      promotion: promo,
      isCastleKingside: flags === FLAG_CASTLE_K,
      isCastleQueenside: flags === FLAG_CASTLE_Q,
      isEnPassant: flags === FLAG_EP,
      isCheck: board.inCheck(),
      isCheckmate: status === 'checkmate',
      fenBefore,
      fenAfter,
    };

    this.state.moves.push(record);
    this.state.selectedSq = null;
    this.state.viewPly = this.state.moves.length;
    this.state.status = status;

    if (status === 'checkmate') {
      this.state.winner = color;
      soundManager.play('gameover');
    } else if (status !== 'playing') {
      this.state.winner = null;
      soundManager.play('gameover');
    } else if (record.isCheck) {
      soundManager.play('check');
    } else if (record.isCastleKingside || record.isCastleQueenside) {
      soundManager.play('castle');
    } else if (captured !== 0) {
      soundManager.play('capture');
    } else {
      soundManager.play('move');
    }

    this.persistState();
    this.renderAll();

    if (status !== 'playing' && this.state.moves.length > 0) {
      this.runPostGameAnalysis();
    }
  }

  private requestAiMove(): void {
    this.state.isAiThinking = true;
    this.renderAll();

    const reqId = `play_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.pendingWorkerReqId = reqId;

    this.worker.postMessage({
      type: 'play',
      id: reqId,
      fen: this.state.board.toFen(),
      difficulty: this.state.settings.difficulty,
    });
  }

  private runPostGameAnalysis(): void {
    if (this.state.moves.length === 0 || this.state.isAnalyzing) return;

    this.state.isAnalyzing = true;
    const reqId = `analyze_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.pendingWorkerReqId = reqId;

    this.analysisTriggerArea.classList.add('hidden');
    this.analysisProgressArea.classList.remove('hidden');
    this.analysisProgressBar.style.width = '0%';
    this.analysisProgressText.textContent = `0 / ${this.state.moves.length}`;

    this.worker.postMessage({
      type: 'analyze',
      id: reqId,
      initialFen: START_FEN,
      movesUci: this.state.moves.map((m) => m.uci),
      playerColor: this.state.playerColor,
    });
  }

  private handleWorkerMessage(msg: {
    type: string;
    id: string;
    uci?: string | null;
    evalWhiteCp?: number;
    current?: number;
    total?: number;
    summary?: PostGameSummary;
    message?: string;
  }): void {
    if (msg.id !== this.pendingWorkerReqId) return;

    if (msg.type === 'playResult') {
      this.state.isAiThinking = false;
      if (typeof msg.evalWhiteCp === 'number') {
        this.state.liveEvalWhiteCp = msg.evalWhiteCp;
      }
      if (msg.uci && this.state.status === 'playing') {
        const move = this.state.board.uciToMove(msg.uci);
        if (move !== null) {
          this.applyMove(move);
          return;
        }
      }
      this.renderAll();
    } else if (msg.type === 'analysisProgress') {
      const cur = msg.current ?? 0;
      const tot = Math.max(1, msg.total ?? 1);
      const pct = Math.round((cur / tot) * 100);
      this.analysisProgressBar.style.width = `${pct}%`;
      this.analysisProgressText.textContent = `${cur} / ${tot}`;
    } else if (msg.type === 'analysisResult' && msg.summary) {
      this.state.isAnalyzing = false;
      this.state.analysis = msg.summary;
      this.state.activeTab = 'coach';
      // Jump directly to first player mistake/blunder if one exists, otherwise ply 1
      const firstErr = msg.summary.moves.find(
        (m) =>
          m.color === msg.summary!.playerColor &&
          (m.quality === 'blunder' || m.quality === 'mistake' || m.quality === 'inaccuracy'),
      );
      this.state.viewPly = firstErr ? firstErr.ply : Math.min(1, this.state.moves.length);
      this.state.previewBestMove = false;
      this.persistState();
      this.renderAll();
    } else if (msg.type === 'error') {
      this.state.isAiThinking = false;
      this.state.isAnalyzing = false;
      console.error('Worker error:', msg.message);
      this.renderAll();
    }
  }

  private undoPlayerMove(): void {
    if (this.state.isAiThinking || this.state.status !== 'playing' || this.state.moves.length === 0) {
      return;
    }

    // Undo AI's reply + player's last move (or just player's move if AI hasn't moved yet)
    const undoCount =
      this.state.board.turn === this.state.playerColor && this.state.moves.length >= 2
        ? 2
        : 1;

    for (let i = 0; i < undoCount; i++) {
      this.state.board.undoMove();
      this.state.moves.pop();
    }
    this.state.selectedSq = null;
    this.state.viewPly = this.state.moves.length;
    this.persistState();
    this.renderAll();
  }

  private resignGame(): void {
    if (this.state.status !== 'playing') return;
    this.pendingWorkerReqId = '';
    this.state.isAiThinking = false;
    this.state.status = 'resigned';
    this.state.winner = this.state.playerColor === 'w' ? 'b' : 'w';
    soundManager.play('gameover');
    this.persistState();
    this.renderAll();

    if (this.state.moves.length > 0) {
      this.runPostGameAnalysis();
    }
  }

  private getDisplayedBoard(): {
    board: ChessBoard;
    lastMove: { from: number; to: number } | null;
    arrows: BoardArrow[];
    bestHighlightSquares: [number, number] | null;
    activeEvalWhiteCp: number;
  } {
    const targetPly = this.state.viewPly;
    const analysis = this.state.analysis;
    const isCoachContext = analysis !== null && targetPly > 0;
    const moveAnalysis = isCoachContext ? analysis.moves[targetPly - 1] : undefined;

    // Build board up to targetPly - 1 if previewing best move, else targetPly
    const board = ChessBoard.fromFen(START_FEN);
    const stopPly =
      this.state.previewBestMove && moveAnalysis ? targetPly - 1 : targetPly;

    for (let i = 0; i < stopPly; i++) {
      const m = board.uciToMove(this.state.moves[i].uci);
      if (m !== null) board.makeMove(m);
    }

    let lastMove: { from: number; to: number } | null = null;
    let bestHighlightSquares: [number, number] | null = null;
    const arrows: BoardArrow[] = [];

    if (this.state.previewBestMove && moveAnalysis) {
      const bestInternal = board.uciToMove(moveAnalysis.bestMoveUci);
      if (bestInternal !== null) {
        board.makeMove(bestInternal);
      }
      bestHighlightSquares = [moveAnalysis.bestFrom, moveAnalysis.bestTo];
      arrows.push({
        from: moveAnalysis.bestFrom,
        to: moveAnalysis.bestTo,
        kind: 'best',
      });
    } else {
      if (targetPly > 0) {
        const rec = this.state.moves[targetPly - 1];
        lastMove = { from: rec.from, to: rec.to };
      }

      if (moveAnalysis && this.state.activeTab === 'coach') {
        if (moveAnalysis.playedUci !== moveAnalysis.bestMoveUci) {
          arrows.push({
            from: moveAnalysis.playedFrom,
            to: moveAnalysis.playedTo,
            kind: 'played',
          });
        }
        arrows.push({
          from: moveAnalysis.bestFrom,
          to: moveAnalysis.bestTo,
          kind: 'best',
        });
      }
    }

    let activeEvalWhiteCp = this.state.liveEvalWhiteCp;
    if (analysis && targetPly > 0 && analysis.moves[targetPly - 1]) {
      activeEvalWhiteCp = this.state.previewBestMove
        ? analysis.moves[targetPly - 1].bestEvalWhiteCp
        : analysis.moves[targetPly - 1].evalAfterWhiteCp;
    } else if (targetPly === 0) {
      activeEvalWhiteCp = 0;
    }

    return {
      board,
      lastMove,
      arrows,
      bestHighlightSquares,
      activeEvalWhiteCp,
    };
  }

  private renderAll(): void {
    this.renderHeaderAndToggles();
    this.renderBoard();
    this.renderPlayerBars();
    this.renderEvalBar();
    this.renderMoveList();
    this.renderTabsAndBanner();
    this.coachPanel.render(
      this.state.analysis,
      this.state.viewPly,
      this.state.previewBestMove,
    );
  }

  private renderHeaderAndToggles(): void {
    const soundBtn = document.getElementById('btn-sound-toggle')!;
    soundBtn.textContent = this.state.settings.soundEnabled ? '🔊' : '🔇';

    const dot = this.state.status === 'playing'
      ? this.state.isAiThinking
        ? '<span class="w-2 h-2 rounded-full bg-amber-400"></span><span>Engine thinking...</span>'
        : '<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Live Match</span>'
      : '<span class="w-2 h-2 rounded-full bg-sky-400"></span><span>Post-Game Review</span>';
    this.headerStatusEl.innerHTML = dot;
  }

  private renderBoard(): void {
    const { board, lastMove, arrows, bestHighlightSquares } = this.getDisplayedBoard();
    const isAtLiveTip = this.state.viewPly === this.state.moves.length;
    const interactive =
      this.state.status === 'playing' &&
      !this.state.isAiThinking &&
      isAtLiveTip &&
      board.turn === this.state.playerColor;

    const legalMoves = interactive ? board.generateLegalMoves() : [];
    const legalTargets = buildLegalTargetsMap(legalMoves, this.state.selectedSq);

    this.boardView.render({
      board,
      flipped: this.state.flipped,
      interactive,
      playerColor: this.state.playerColor,
      selectedSq: interactive ? this.state.selectedSq : null,
      legalTargets,
      lastMove,
      bestHighlightSquares,
      arrows,
      showCoordinates: this.state.settings.showCoordinates,
    });
  }

  private renderPlayerBars(): void {
    const { board } = this.getDisplayedBoard();
    const mat = board.getMaterialBalance();
    const preset = DIFFICULTY_PRESETS[this.state.settings.difficulty];

    const topIsWhite = this.state.flipped;
    const playerIsTop = (this.state.playerColor === 'w') === topIsWhite;

    const topNameEl = document.getElementById('top-name')!;
    const topBadgeEl = document.getElementById('top-badge')!;
    const topAvatarEl = document.getElementById('top-avatar')!;
    const topCapEl = document.getElementById('top-captured')!;
    const topAdvEl = document.getElementById('top-material-adv')!;

    const botNameEl = document.getElementById('bottom-name')!;
    const botBadgeEl = document.getElementById('bottom-badge')!;
    const botAvatarEl = document.getElementById('bottom-avatar')!;
    const botCapEl = document.getElementById('bottom-captured')!;
    const botAdvEl = document.getElementById('bottom-material-adv')!;

    topNameEl.textContent = playerIsTop ? 'You' : `Coach AI (${preset.label})`;
    topBadgeEl.textContent = playerIsTop
      ? topIsWhite ? 'White' : 'Black'
      : `Elo ${preset.elo}`;
    topAvatarEl.textContent = topIsWhite ? '♔' : '♚';
    topAvatarEl.className = topIsWhite
      ? 'w-8 h-8 rounded-lg bg-stone-100 text-stone-950 border border-stone-300 flex items-center justify-center text-sm font-bold shrink-0'
      : 'w-8 h-8 rounded-lg bg-stone-800 text-stone-100 border border-stone-700 flex items-center justify-center text-sm font-bold shrink-0';

    botNameEl.textContent = !playerIsTop ? 'You' : `Coach AI (${preset.label})`;
    botBadgeEl.textContent = !playerIsTop
      ? !topIsWhite ? 'White' : 'Black'
      : `Elo ${preset.elo}`;
    botAvatarEl.textContent = !topIsWhite ? '♔' : '♚';
    botAvatarEl.className = !topIsWhite
      ? 'w-8 h-8 rounded-lg bg-stone-100 text-stone-950 border border-stone-300 flex items-center justify-center text-sm font-bold shrink-0'
      : 'w-8 h-8 rounded-lg bg-stone-800 text-stone-100 border border-stone-700 flex items-center justify-center text-sm font-bold shrink-0';

    const topCaptured = topIsWhite ? mat.capturedByWhite : mat.capturedByBlack;
    const botCaptured = !topIsWhite ? mat.capturedByWhite : mat.capturedByBlack;
    topCapEl.textContent = topCaptured.map((t) => PIECE_UNICODE_CAPTURED[t] ?? '').join('');
    botCapEl.textContent = botCaptured.map((t) => PIECE_UNICODE_CAPTURED[t] ?? '').join('');

    const diff = mat.whiteCp - mat.blackCp;
    const topAdv = topIsWhite ? diff : -diff;
    const botAdv = !topIsWhite ? diff : -diff;
    topAdvEl.textContent = topAdv > 0 ? `+${Math.round(topAdv / 100)}` : '';
    botAdvEl.textContent = botAdv > 0 ? `+${Math.round(botAdv / 100)}` : '';

    if (this.state.isAiThinking) {
      this.topThinkingEl.classList.remove('hidden');
      this.topThinkingEl.classList.add('flex');
    } else {
      this.topThinkingEl.classList.add('hidden');
      this.topThinkingEl.classList.remove('flex');
    }

    if (this.state.status !== 'playing') {
      this.turnIndicatorEl.textContent = 'Game Over';
    } else if (this.state.viewPly !== this.state.moves.length) {
      this.turnIndicatorEl.textContent = `Reviewing #${this.state.viewPly}`;
    } else {
      this.turnIndicatorEl.textContent =
        this.state.board.turn === this.state.playerColor ? 'Your Turn' : 'Engine Turn';
    }
  }

  private renderEvalBar(): void {
    const show =
      this.state.settings.showEvalBar ||
      this.state.analysis !== null ||
      this.state.activeTab === 'coach';

    if (!show) {
      this.evalBarContainer.classList.add('hidden');
      return;
    }

    this.evalBarContainer.classList.remove('hidden');
    this.evalBarContainer.classList.toggle('flipped', this.state.flipped);

    const { activeEvalWhiteCp } = this.getDisplayedBoard();
    const whitePct = evalToWhiteBarPct(activeEvalWhiteCp);
    this.evalBarWhite.style.height = `${whitePct}%`;
    this.evalBarLabel.textContent = formatEvalLabel(activeEvalWhiteCp);
  }

  private renderMoveList(): void {
    const moves = this.state.moves;
    this.moveCountEl.textContent = `${moves.length} ${moves.length === 1 ? 'ply' : 'plies'}`;
    this.navPlyLabelEl.textContent =
      this.state.viewPly === 0 ? 'Start' : `Ply ${this.state.viewPly}/${moves.length}`;

    if (moves.length === 0) {
      this.moveListEl.innerHTML = `
        <div class="p-6 text-center text-xs text-stone-500 font-sans">
          Make a move on the board to begin your game.
        </div>
      `;
      return;
    }

    const frag = document.createDocumentFragment();
    const analysis = this.state.analysis;

    for (let i = 0; i < moves.length; i += 2) {
      const moveNum = i / 2 + 1;
      const wMove = moves[i];
      const bMove = moves[i + 1];

      const row = document.createElement('div');
      row.className = 'move-row px-2 py-0.5';

      const numSpan = document.createElement('span');
      numSpan.className = 'text-xs text-stone-500 pl-1';
      numSpan.textContent = `${moveNum}.`;
      row.appendChild(numSpan);

      row.appendChild(this.createMoveCell(wMove, analysis?.moves[wMove.ply - 1]?.quality));
      if (bMove) {
        row.appendChild(this.createMoveCell(bMove, analysis?.moves[bMove.ply - 1]?.quality));
      } else {
        row.appendChild(document.createElement('span'));
      }
      frag.appendChild(row);
    }

    this.moveListEl.replaceChildren(frag);

    const activeCell = this.moveListEl.querySelector('.move-cell-active');
    if (activeCell) {
      activeCell.scrollIntoView({ block: 'nearest' });
    }
  }

  private createMoveCell(rec: MoveRecord, quality?: string): HTMLElement {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `move-cell text-left text-stone-200 ${
      this.state.viewPly === rec.ply ? 'move-cell-active' : ''
    }`;

    let badgeHtml = '';
    if (quality === 'blunder') badgeHtml = '<span class="text-[10px] text-rose-400 font-bold">??</span>';
    else if (quality === 'mistake') badgeHtml = '<span class="text-[10px] text-orange-400 font-bold">?</span>';
    else if (quality === 'inaccuracy') badgeHtml = '<span class="text-[10px] text-amber-300 font-bold">?!</span>';
    else if (quality === 'best') badgeHtml = '<span class="text-[10px] text-emerald-400">★</span>';

    cell.innerHTML = `<span>${rec.san}</span>${badgeHtml}`;
    cell.addEventListener('click', () => this.jumpToPly(rec.ply));
    return cell;
  }

  private renderTabsAndBanner(): void {
    const playTabBtn = document.getElementById('tab-btn-play')!;
    const coachTabBtn = document.getElementById('tab-btn-coach')!;
    const playPanel = document.getElementById('tab-panel-play')!;
    const coachPanel = document.getElementById('tab-panel-coach')!;

    playTabBtn.classList.toggle('sidebar-tab-active', this.state.activeTab === 'play');
    coachTabBtn.classList.toggle('sidebar-tab-active', this.state.activeTab === 'coach');
    playPanel.classList.toggle('hidden', this.state.activeTab !== 'play');
    coachPanel.classList.toggle('hidden', this.state.activeTab !== 'coach');

    this.coachTabBadge.classList.toggle('hidden', this.state.analysis === null);

    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement;
    const resignBtn = document.getElementById('btn-resign') as HTMLButtonElement;
    undoBtn.disabled =
      this.state.status !== 'playing' || this.state.isAiThinking || this.state.moves.length === 0;
    resignBtn.disabled = this.state.status !== 'playing';

    if (this.state.status === 'playing') {
      this.gameOverBanner.classList.add('hidden');
      this.btnCoachAnalyzeNow.classList.add('hidden');
      return;
    }

    this.gameOverBanner.classList.remove('hidden');
    const playerWon = this.state.winner === this.state.playerColor;
    const isDraw = this.state.winner === null;

    this.gameOverTag.textContent = isDraw ? 'Draw' : playerWon ? 'Victory' : 'Defeat';
    const statusTitles: Record<GameStatus, string> = {
      playing: '',
      checkmate: 'Checkmate',
      stalemate: 'Stalemate',
      draw_repetition: 'Draw by Repetition',
      draw_fifty_move: '50-Move Draw',
      draw_insufficient: 'Insufficient Material',
      resigned: 'Game Resigned',
    };
    this.gameOverTitle.textContent = statusTitles[this.state.status];
    this.gameOverSubtitle.textContent = isDraw
      ? 'The game ended in a draw.'
      : playerWon
        ? 'Well played! Review your best moments below.'
        : 'Review the turning points and best moves you could have played.';

    if (this.state.isAnalyzing) {
      this.analysisTriggerArea.classList.add('hidden');
      this.analysisProgressArea.classList.remove('hidden');
    } else if (this.state.analysis !== null || this.state.moves.length === 0) {
      this.analysisTriggerArea.classList.add('hidden');
      this.analysisProgressArea.classList.add('hidden');
    } else {
      this.analysisTriggerArea.classList.remove('hidden');
      this.analysisProgressArea.classList.add('hidden');
      this.btnCoachAnalyzeNow.classList.remove('hidden');
    }
  }
}

new ChessApp();
