// Deterministic PRNG (Mulberry32) for consistent Zobrist keys across main thread and worker
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = createRng(0x51a7c9e3);

// 13 piece slots (0..12) * 64 squares
export const PIECE_HASH_HI = new Uint32Array(13 * 64);
export const PIECE_HASH_LO = new Uint32Array(13 * 64);

for (let p = 1; p <= 12; p++) {
  for (let sq = 0; sq < 64; sq++) {
    PIECE_HASH_HI[p * 64 + sq] = rng();
    PIECE_HASH_LO[p * 64 + sq] = rng();
  }
}

export const TURN_HASH_HI = rng();
export const TURN_HASH_LO = rng();

export const CASTLE_HASH_HI = new Uint32Array(16);
export const CASTLE_HASH_LO = new Uint32Array(16);
for (let i = 0; i < 16; i++) {
  CASTLE_HASH_HI[i] = rng();
  CASTLE_HASH_LO[i] = rng();
}

export const EP_FILE_HASH_HI = new Uint32Array(8);
export const EP_FILE_HASH_LO = new Uint32Array(8);
for (let f = 0; f < 8; f++) {
  EP_FILE_HASH_HI[f] = rng();
  EP_FILE_HASH_LO[f] = rng();
}
