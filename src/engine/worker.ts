import { z } from 'zod';
import {
  ColorSchema,
  DIFFICULTY_PRESETS,
  DifficultyIdSchema,
} from '../schemas.ts';
import { analyzeGameMoves } from './analyzer.ts';
import { ChessBoard } from './chess.ts';
import { SearchEngine } from './search.ts';

const PlayRequestSchema = z.object({
  type: z.literal('play'),
  id: z.string(),
  fen: z.string(),
  difficulty: DifficultyIdSchema,
});

const AnalyzeRequestSchema = z.object({
  type: z.literal('analyze'),
  id: z.string(),
  initialFen: z.string(),
  movesUci: z.array(z.string()),
  playerColor: ColorSchema,
});

const WorkerRequestSchema = z.discriminatedUnion('type', [
  PlayRequestSchema,
  AnalyzeRequestSchema,
]);

export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;

const engine = new SearchEngine();

self.onmessage = (event: MessageEvent<unknown>) => {
  const parsed = WorkerRequestSchema.safeParse(event.data);
  if (!parsed.success) {
    self.postMessage({
      type: 'error',
      id: (event.data as { id?: string })?.id ?? 'unknown',
      message: `Invalid worker request: ${parsed.error.message}`,
    });
    return;
  }

  const req = parsed.data;
  try {
    if (req.type === 'play') {
      const board = ChessBoard.fromFen(req.fen);
      const config = DIFFICULTY_PRESETS[req.difficulty];
      const result = engine.findMoveForDifficulty(board, config);

      if (result.bestMove === 0) {
        self.postMessage({
          type: 'playResult',
          id: req.id,
          uci: null,
          san: null,
          evalWhiteCp: result.scoreWhiteCp,
        });
        return;
      }

      const uci = board.moveToUci(result.bestMove);
      const san = board.moveToSan(result.bestMove);
      self.postMessage({
        type: 'playResult',
        id: req.id,
        uci,
        san,
        evalWhiteCp: result.scoreWhiteCp,
      });
    } else if (req.type === 'analyze') {
      const summary = analyzeGameMoves(
        req.initialFen,
        req.movesUci,
        req.playerColor,
        (current, total) => {
          self.postMessage({
            type: 'analysisProgress',
            id: req.id,
            current,
            total,
          });
        },
      );
      self.postMessage({
        type: 'analysisResult',
        id: req.id,
        summary,
      });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: req.id,
      message: err instanceof Error ? err.message : 'Unknown worker error',
    });
  }
};
