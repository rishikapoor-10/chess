import type { MoveAnalysis, MoveQuality, PostGameSummary } from '../schemas.ts';

export function formatEvalLabel(whiteCp: number): string {
  if (Math.abs(whiteCp) > 90000) {
    const plies = 100000 - Math.abs(whiteCp);
    const moves = Math.max(1, Math.ceil(plies / 2));
    return `${whiteCp > 0 ? '+' : '-'}M${moves}`;
  }
  const pawns = whiteCp / 100;
  const sign = pawns > 0.05 ? '+' : '';
  return `${sign}${pawns.toFixed(1)}`;
}

export function evalToWhiteBarPct(whiteCp: number): number {
  if (Math.abs(whiteCp) > 90000) {
    return whiteCp > 0 ? 98 : 2;
  }
  // Smooth sigmoid mapping +-800 cp to ~5%-95%
  const clamped = Math.max(-1200, Math.min(1200, whiteCp));
  const pct = 50 + 48 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
  return Math.max(4, Math.min(96, pct));
}

const QUALITY_LABELS: Record<MoveQuality, string> = {
  best: 'Best Move',
  excellent: 'Excellent',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
  book: 'Book',
};

export interface CoachPanelCallbacks {
  onJumpToPly: (ply: number) => void;
  onTogglePreviewBest: () => void;
}

export class CoachPanel {
  private emptyEl: HTMLElement;
  private contentEl: HTMLElement;
  private playerAccEl: HTMLElement;
  private avgCplEl: HTMLElement;
  private errorsCountEl: HTMLElement;
  private qualityPillsEl: HTMLElement;
  private evalChartEl: SVGSVGElement;
  private navLabelEl: HTMLElement;
  private movePlyEl: HTMLElement;
  private movePlayedEl: HTMLElement;
  private qualityBadgeEl: HTMLElement;
  private summaryTextEl: HTMLElement;
  private compPlayedEl: HTMLElement;
  private compPlayedEvalEl: HTMLElement;
  private compBestEl: HTMLElement;
  private compBestEvalEl: HTMLElement;
  private reasonsListEl: HTMLElement;
  private pvLineEl: HTMLElement;
  private previewBtnEl: HTMLButtonElement;
  private callbacks: CoachPanelCallbacks;

  constructor(callbacks: CoachPanelCallbacks) {
    this.callbacks = callbacks;
    this.emptyEl = document.getElementById('coach-empty-state')!;
    this.contentEl = document.getElementById('coach-content')!;
    this.playerAccEl = document.getElementById('coach-player-acc')!;
    this.avgCplEl = document.getElementById('coach-avg-cpl')!;
    this.errorsCountEl = document.getElementById('coach-errors-count')!;
    this.qualityPillsEl = document.getElementById('coach-quality-pills')!;
    this.evalChartEl = document.getElementById('eval-chart') as unknown as SVGSVGElement;
    this.navLabelEl = document.getElementById('coach-nav-label')!;
    this.movePlyEl = document.getElementById('coach-move-ply')!;
    this.movePlayedEl = document.getElementById('coach-move-played')!;
    this.qualityBadgeEl = document.getElementById('coach-quality-badge')!;
    this.summaryTextEl = document.getElementById('coach-summary-text')!;
    this.compPlayedEl = document.getElementById('coach-comp-played')!;
    this.compPlayedEvalEl = document.getElementById('coach-comp-played-eval')!;
    this.compBestEl = document.getElementById('coach-comp-best')!;
    this.compBestEvalEl = document.getElementById('coach-comp-best-eval')!;
    this.reasonsListEl = document.getElementById('coach-reasons-list')!;
    this.pvLineEl = document.getElementById('coach-pv-line')!;
    this.previewBtnEl = document.getElementById('btn-preview-best') as HTMLButtonElement;

    this.previewBtnEl.addEventListener('click', () => {
      this.callbacks.onTogglePreviewBest();
    });
  }

  public render(
    summary: PostGameSummary | null,
    selectedPly: number,
    isPreviewingBest: boolean,
  ): void {
    if (!summary || summary.moves.length === 0) {
      this.emptyEl.classList.remove('hidden');
      this.contentEl.classList.add('hidden');
      return;
    }

    this.emptyEl.classList.add('hidden');
    this.contentEl.classList.remove('hidden');

    // Summary stats
    this.playerAccEl.textContent = `${summary.playerAccuracy.toFixed(1)}%`;
    this.avgCplEl.textContent = `${summary.averageCpLoss}`;
    const errTotal = summary.counts.mistake + summary.counts.blunder;
    this.errorsCountEl.textContent = String(errTotal);

    // Quality pills
    const pillSpecs: { key: keyof PostGameSummary['counts']; label: string; cls: string }[] = [
      { key: 'best', label: 'Best', cls: 'quality-best' },
      { key: 'excellent', label: 'Excellent', cls: 'quality-excellent' },
      { key: 'good', label: 'Good', cls: 'quality-good' },
      { key: 'inaccuracy', label: 'Inaccuracy', cls: 'quality-inaccuracy' },
      { key: 'mistake', label: 'Mistake', cls: 'quality-mistake' },
      { key: 'blunder', label: 'Blunder', cls: 'quality-blunder' },
    ];
    this.qualityPillsEl.replaceChildren();
    for (const spec of pillSpecs) {
      const count = summary.counts[spec.key];
      if (count === 0) continue;
      const span = document.createElement('span');
      span.className = `px-2 py-0.5 rounded-full font-medium ${spec.cls}`;
      span.textContent = `${count} ${spec.label}`;
      this.qualityPillsEl.appendChild(span);
    }

    // Active move (clamp ply to >= 1 for coach card if viewing ply 0)
    const inspectPly = selectedPly > 0 ? selectedPly : 1;
    const analysis: MoveAnalysis | undefined = summary.moves[inspectPly - 1];
    this.renderChart(summary, inspectPly);

    if (!analysis) return;

    const moveNum = Math.ceil(analysis.ply / 2);
    const sideLabel = analysis.color === 'w' ? `${moveNum}.` : `${moveNum}...`;
    const isPlayerMove = analysis.color === summary.playerColor;

    this.navLabelEl.textContent = `Move ${sideLabel} ${analysis.playedSan}`;
    this.movePlyEl.textContent = `${sideLabel} (${isPlayerMove ? 'You' : 'Engine'})`;
    this.movePlayedEl.textContent = analysis.playedSan;

    this.qualityBadgeEl.className = `quality-badge quality-${analysis.quality}`;
    this.qualityBadgeEl.textContent = QUALITY_LABELS[analysis.quality];

    this.summaryTextEl.textContent = analysis.coachingSummary;

    this.compPlayedEl.textContent = analysis.playedSan;
    this.compPlayedEvalEl.textContent = `Eval: ${formatEvalLabel(analysis.evalAfterWhiteCp)}`;

    this.compBestEl.textContent = analysis.bestMoveSan;
    this.compBestEvalEl.textContent = `Eval: ${formatEvalLabel(analysis.bestEvalWhiteCp)}`;

    this.reasonsListEl.replaceChildren();
    for (const reason of analysis.coachingReasons) {
      const li = document.createElement('li');
      li.textContent = reason;
      this.reasonsListEl.appendChild(li);
    }

    this.pvLineEl.textContent =
      analysis.pvSan.length > 0 ? analysis.pvSan.join(' ') : analysis.bestMoveSan;

    const hasBetterMove = analysis.playedUci !== analysis.bestMoveUci;
    this.previewBtnEl.disabled = !hasBetterMove;
    this.previewBtnEl.textContent = !hasBetterMove
      ? '✓ You played the best move'
      : isPreviewingBest
        ? '↩ Return to Played Move'
        : `👁 Preview ${analysis.bestMoveSan} on Board`;
  }

  private renderChart(summary: PostGameSummary, activePly: number): void {
    const W = 320;
    const H = 72;
    const midY = H / 2;
    const moves = summary.moves;
    const n = moves.length;

    const points: { x: number; y: number; ply: number; quality: MoveQuality; isPlayer: boolean }[] = [];

    for (let i = 0; i < n; i++) {
      const m = moves[i];
      const x = n === 1 ? W / 2 : (i / (n - 1)) * (W - 12) + 6;
      const clamped = Math.max(-700, Math.min(700, m.evalAfterWhiteCp));
      // Positive White eval goes UP (smaller y)
      const y = midY - (clamped / 700) * (midY - 6);
      points.push({
        x,
        y,
        ply: m.ply,
        quality: m.quality,
        isPlayer: m.color === summary.playerColor,
      });
    }

    const ns = 'http://www.w3.org/2000/svg';
    this.evalChartEl.replaceChildren();

    // Baseline (0.0)
    const zeroLine = document.createElementNS(ns, 'line');
    zeroLine.setAttribute('x1', '0');
    zeroLine.setAttribute('y1', String(midY));
    zeroLine.setAttribute('x2', String(W));
    zeroLine.setAttribute('y2', String(midY));
    zeroLine.setAttribute('stroke', '#44403c');
    zeroLine.setAttribute('stroke-dasharray', '3 3');
    zeroLine.setAttribute('stroke-width', '1');
    this.evalChartEl.appendChild(zeroLine);

    if (points.length > 1) {
      const d = points
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');

      const areaD = `${d} L ${points[points.length - 1].x.toFixed(1)} ${midY} L ${points[0].x.toFixed(1)} ${midY} Z`;
      const area = document.createElementNS(ns, 'path');
      area.setAttribute('d', areaD);
      area.setAttribute('fill', 'rgba(16, 185, 129, 0.16)');
      this.evalChartEl.appendChild(area);

      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', '#e7e5e4');
      path.setAttribute('stroke-width', '1.8');
      this.evalChartEl.appendChild(path);
    }

    // Highlight mistake/blunder markers + active ply marker
    for (const p of points) {
      const isErr = p.isPlayer && (p.quality === 'mistake' || p.quality === 'blunder');
      const isActive = p.ply === activePly;
      if (!isErr && !isActive) continue;

      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', String(p.x));
      circle.setAttribute('cy', String(p.y));
      circle.setAttribute('r', isActive ? '4.5' : '3.2');
      circle.setAttribute(
        'fill',
        p.quality === 'blunder'
          ? '#f43f5e'
          : p.quality === 'mistake'
            ? '#f97316'
            : '#10b981',
      );
      if (isActive) {
        circle.setAttribute('stroke', '#ffffff');
        circle.setAttribute('stroke-width', '1.5');
      }
      this.evalChartEl.appendChild(circle);
    }

    this.evalChartEl.onclick = (e: MouseEvent) => {
      const rect = this.evalChartEl.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      let nearest = points[0];
      let bestDist = Infinity;
      for (const p of points) {
        const dist = Math.abs(p.x - relX);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = p;
        }
      }
      if (nearest) {
        this.callbacks.onJumpToPly(nearest.ply);
      }
    };
  }
}
