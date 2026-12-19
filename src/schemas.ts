import { z } from 'zod';

export const ColorSchema = z.enum(['w', 'b']);
export type Color = z.infer<typeof ColorSchema>;

export const PieceTypeSchema = z.enum(['p', 'n', 'b', 'r', 'q', 'k']);
export type PieceType = z.infer<typeof PieceTypeSchema>;

export const PromotionPieceSchema = z.enum(['q', 'r', 'b', 'n']);
export type PromotionPiece = z.infer<typeof PromotionPieceSchema>;

export const DifficultyIdSchema = z.enum([
  'beginner',
  'casual',
  'club',
  'master',
  'grandmaster',
]);
export type DifficultyId = z.infer<typeof DifficultyIdSchema>;

export const PlayerColorPreferenceSchema = z.enum(['w', 'b', 'random']);
export type PlayerColorPreference = z.infer<typeof PlayerColorPreferenceSchema>;

export const DifficultyConfigSchema = z.object({
  id: DifficultyIdSchema,
  label: z.string(),
  elo: z.number().int().positive(),
  tagline: z.string(),
  depth: z.number().int().min(1).max(8),
  timeLimitMs: z.number().int().min(50).max(5000),
  noiseCp: z.number().int().min(0).max(300),
  blunderChance: z.number().min(0).max(1),
  useQuiescence: z.boolean(),
});
export type DifficultyConfig = z.infer<typeof DifficultyConfigSchema>;

export const DIFFICULTY_PRESETS: Record<DifficultyId, DifficultyConfig> = {
  beginner: DifficultyConfigSchema.parse({
    id: 'beginner',
    label: 'Novice',
    elo: 600,
    tagline: 'Gentle pace with occasional oversights',
    depth: 1,
    timeLimitMs: 120,
    noiseCp: 160,
    blunderChance: 0.22,
    useQuiescence: false,
  }),
  casual: DifficultyConfigSchema.parse({
    id: 'casual',
    label: 'Casual',
    elo: 1000,
    tagline: 'Spots simple captures and threats',
    depth: 2,
    timeLimitMs: 250,
    noiseCp: 65,
    blunderChance: 0.08,
    useQuiescence: true,
  }),
  club: DifficultyConfigSchema.parse({
    id: 'club',
    label: 'Club',
    elo: 1450,
    tagline: 'Solid tactics and balanced positional play',
    depth: 3,
    timeLimitMs: 500,
    noiseCp: 15,
    blunderChance: 0,
    useQuiescence: true,
  }),
  master: DifficultyConfigSchema.parse({
    id: 'master',
    label: 'Master',
    elo: 1850,
    tagline: 'Sharp calculation and strong endgame technique',
    depth: 4,
    timeLimitMs: 1000,
    noiseCp: 0,
    blunderChance: 0,
    useQuiescence: true,
  }),
  grandmaster: DifficultyConfigSchema.parse({
    id: 'grandmaster',
    label: 'Grandmaster',
    elo: 2200,
    tagline: 'Deep iterative search with full tactical vision',
    depth: 5,
    timeLimitMs: 1800,
    noiseCp: 0,
    blunderChance: 0,
    useQuiescence: true,
  }),
};

export const GameSettingsSchema = z.object({
  difficulty: DifficultyIdSchema.default('club'),
  playerPreference: PlayerColorPreferenceSchema.default('w'),
  soundEnabled: z.boolean().default(true),
  showCoordinates: z.boolean().default(true),
  showEvalBar: z.boolean().default(false),
});
export type GameSettings = z.infer<typeof GameSettingsSchema>;

export const MoveRecordSchema = z.object({
  ply: z.number().int().min(1),
  from: z.number().int().min(0).max(63),
  to: z.number().int().min(0).max(63),
  fromAlg: z.string().length(2),
  toAlg: z.string().length(2),
  uci: z.string().min(4).max(5),
  san: z.string().min(2),
  color: ColorSchema,
  piece: PieceTypeSchema,
  captured: PieceTypeSchema.optional(),
  promotion: PromotionPieceSchema.optional(),
  isCastleKingside: z.boolean(),
  isCastleQueenside: z.boolean(),
  isEnPassant: z.boolean(),
  isCheck: z.boolean(),
  isCheckmate: z.boolean(),
  fenBefore: z.string(),
  fenAfter: z.string(),
});
export type MoveRecord = z.infer<typeof MoveRecordSchema>;

export const GameStatusSchema = z.enum([
  'playing',
  'checkmate',
  'stalemate',
  'draw_repetition',
  'draw_fifty_move',
  'draw_insufficient',
  'resigned',
]);
export type GameStatus = z.infer<typeof GameStatusSchema>;

export const MoveQualitySchema = z.enum([
  'best',
  'excellent',
  'good',
  'inaccuracy',
  'mistake',
  'blunder',
  'book',
]);
export type MoveQuality = z.infer<typeof MoveQualitySchema>;

export const MoveAnalysisSchema = z.object({
  ply: z.number().int().min(1),
  color: ColorSchema,
  playedSan: z.string(),
  playedUci: z.string(),
  playedFrom: z.number().int().min(0).max(63),
  playedTo: z.number().int().min(0).max(63),
  bestMoveSan: z.string(),
  bestMoveUci: z.string(),
  bestFrom: z.number().int().min(0).max(63),
  bestTo: z.number().int().min(0).max(63),
  /** Evaluation BEFORE the move, from White's perspective (centipawns; +-100000 for mate) */
  evalBeforeWhiteCp: z.number(),
  /** Evaluation AFTER the played move, from White's perspective */
  evalAfterWhiteCp: z.number(),
  /** Evaluation AFTER the best move, from White's perspective */
  bestEvalWhiteCp: z.number(),
  /** Centipawn loss from the mover's perspective (>= 0) */
  cpLoss: z.number().min(0),
  quality: MoveQualitySchema,
  pvSan: z.array(z.string()),
  pvUci: z.array(z.string()),
  coachingSummary: z.string(),
  coachingReasons: z.array(z.string()),
  missedMateIn: z.number().int().positive().optional(),
  allowedMateIn: z.number().int().positive().optional(),
});
export type MoveAnalysis = z.infer<typeof MoveAnalysisSchema>;

export const PostGameSummarySchema = z.object({
  playerColor: ColorSchema,
  playerAccuracy: z.number().min(0).max(100),
  aiAccuracy: z.number().min(0).max(100),
  averageCpLoss: z.number().min(0),
  counts: z.object({
    best: z.number().int().min(0),
    excellent: z.number().int().min(0),
    good: z.number().int().min(0),
    inaccuracy: z.number().int().min(0),
    mistake: z.number().int().min(0),
    blunder: z.number().int().min(0),
  }),
  moves: z.array(MoveAnalysisSchema),
});
export type PostGameSummary = z.infer<typeof PostGameSummarySchema>;

export const SavedGameStateSchema = z.object({
  version: z.literal(1),
  settings: GameSettingsSchema,
  playerColor: ColorSchema,
  status: GameStatusSchema,
  winner: ColorSchema.nullable(),
  moves: z.array(MoveRecordSchema),
  initialFen: z.string(),
  currentFen: z.string(),
  analysis: PostGameSummarySchema.nullable().optional(),
});
export type SavedGameState = z.infer<typeof SavedGameStateSchema>;
