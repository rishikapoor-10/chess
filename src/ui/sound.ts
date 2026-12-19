type SoundKind = 'move' | 'capture' | 'check' | 'castle' | 'gameover';

class SoundManager {
  private ctx: AudioContext | null = null;
  public enabled = true;

  private getContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public play(kind: SoundKind): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    if (kind === 'move') {
      this.tone(ctx, now, 175, 95, 0.06, 0.14, 'triangle');
    } else if (kind === 'capture') {
      this.tone(ctx, now, 320, 110, 0.075, 0.22, 'sawtooth');
    } else if (kind === 'castle') {
      this.tone(ctx, now, 190, 100, 0.055, 0.14, 'triangle');
      this.tone(ctx, now + 0.07, 220, 115, 0.055, 0.14, 'triangle');
    } else if (kind === 'check') {
      this.tone(ctx, now, 520, 390, 0.13, 0.18, 'sine');
    } else if (kind === 'gameover') {
      this.tone(ctx, now, 330, 330, 0.12, 0.14, 'sine');
      this.tone(ctx, now + 0.11, 440, 440, 0.18, 0.14, 'sine');
    }
  }

  private tone(
    ctx: AudioContext,
    startTime: number,
    freqStart: number,
    freqEnd: number,
    duration: number,
    gainPeak: number,
    type: OscillatorType,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + duration);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(gainPeak, startTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}

export const soundManager = new SoundManager();
