/**
 * Renders the predictions-vs-reality ledger (scripts/qa/ledger.ts) as one self-contained
 * HTML page and a Markdown summary (CHG-153). No libraries: inline SVG with native hover
 * titles, a table view under every chart, light and dark colours from CSS variables.
 */
import { APP_SOLVER_BUDGET_MS, brierScore, checkClaims, CLAIMS, withinAppBudget, type ClaimCheck, type RoundRecord } from './ledger';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)} %` : '—');

/** The pooled verdicts after each round: the history behind the latest table. */
export function claimHistory(records: readonly RoundRecord[]): { round: number; checks: ClaimCheck[] }[] {
  return records.map((r, i) => ({ round: r.round, checks: checkClaims(records.slice(0, i + 1)) }));
}

type Point = { round: number; mean: number; low: number; high: number };

/** One small chart: pooled mean and interval after each round, against the claimed band. */
export function bandChart(title: string, points: readonly Point[], band: { low: number; high: number }, format: (x: number) => string): string {
  const W = 360;
  const H = 180;
  const m = { l: 48, r: 12, t: 12, b: 28 };
  const finiteHigh = Number.isFinite(band.high) ? band.high : band.low;
  const values = points.flatMap((p) => [p.low, p.high]).concat([band.low, finiteHigh]).filter(Number.isFinite);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max(0.01, (hi - lo) * 0.1);
  const y0 = lo - pad;
  const y1 = hi + pad;
  const n = Math.max(1, points.length);
  const x = (i: number) => m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i * (W - m.l - m.r)) / (n - 1));
  const y = (v: number) => m.t + ((y1 - Math.min(y1, Math.max(y0, v))) * (H - m.t - m.b)) / (y1 - y0);
  const bandTop = y(Number.isFinite(band.high) ? band.high : y1);
  const ticks = [y0 + pad, (y0 + y1) / 2, y1 - pad];
  const marks = points
    .map((p, i) => `<g><title>Round ${p.round}: ${format(p.mean)} (interval ${format(p.low)} to ${format(p.high)})</title>`
      + `<line x1="${x(i)}" x2="${x(i)}" y1="${y(p.low)}" y2="${y(p.high)}" class="ci"/>`
      + `<circle cx="${x(i)}" cy="${y(p.mean)}" r="4" class="dot"/>`
      + `<rect x="${x(i) - 10}" y="${m.t}" width="20" height="${H - m.t - m.b}" class="hit"/></g>`)
    .join('');
  const line = points.length > 1 ? `<polyline class="line" points="${points.map((p, i) => `${x(i)},${y(p.mean)}`).join(' ')}"/>` : '';
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">`
    + `<rect x="${m.l}" y="${bandTop}" width="${W - m.l - m.r}" height="${Math.max(0, y(band.low) - bandTop)}" class="band"><title>Claimed: ${format(band.low)} to ${Number.isFinite(band.high) ? format(band.high) : 'any higher'}</title></rect>`
    + ticks.map((t) => `<text x="${m.l - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${esc(format(t))}</text>`).join('')
    + `<line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}" class="axis"/>`
    + points.map((p, i) => `<text x="${x(i)}" y="${H - 8}" class="tick" text-anchor="middle">${p.round}</text>`).join('')
    + line + marks + '</svg></figure>';
}

/** Pooled points per claim (rows of a claim merged), after each round. */
function claimSeries(records: readonly RoundRecord[]) {
  return CLAIMS.map((claim) => {
    const points: Point[] = claimHistory(records).map(({ round, checks }) => {
      const mine = checks.filter((c) => c.claim === claim.id);
      const weight = mine.reduce((s, c) => s + c.pooled.n, 0) || 1;
      const avg = (f: (c: ClaimCheck) => number) => mine.reduce((s, c) => s + f(c) * c.pooled.n, 0) / weight;
      return { round, mean: avg((c) => c.pooled.mean), low: Math.min(...mine.map((c) => c.pooled.low)), high: Math.max(...mine.map((c) => c.pooled.high)) };
    });
    return { claim, points };
  });
}

export function renderMarkdown(records: readonly RoundRecord[]): string {
  if (records.length === 0) return '# QA rounds\n\nNo round recorded yet.\n';
  const last = records[records.length - 1];
  const checks = checkClaims(records);
  const alarms = checks.filter((c) => c.verdict === 'below' || c.verdict === 'above');
  const series = records.reduce((s, r) => s + r.forecast.reduce((t, row) => t + row.series.length, 0), 0);
  const lines = [
    `# Predictions vs reality after round ${last.round}`,
    '',
    `${records.length} rounds, ${series} fresh simulated series, ${records.reduce((s, r) => s + r.solver.length, 0)} fresh solver instances. Latest: ${last.at} on ${last.sha.slice(0, 7)}, seeds from ${last.seedOffset}.`,
    '',
    alarms.length ? `**${alarms.length} claim(s) contradicted** by the pooled data:` : 'Every claim with enough series is consistent with the pooled data.',
    ...alarms.map((a) => `- ${a.claim} on ${a.row}: pooled ${pct(a.pooled.mean)} [${pct(a.pooled.low)}, ${pct(a.pooled.high)}], ${a.verdict} the claim`),
    '',
    '| claim | row | pooled mean | interval | series | this round | verdict |',
    '|---|---|---|---|---|---|---|',
    ...checks.map((c) => `| ${c.claim} | ${c.row} | ${pct(c.pooled.mean)} | ${pct(c.pooled.low)} – ${pct(c.pooled.high)} | ${c.pooled.n} | ${pct(c.latest.mean)} | ${c.verdict} |`),
    '',
    `Brier score of the pass / fail forecasts, all rounds: ${brierScore(records.flatMap((r) => r.checks)).toFixed(3)} (0 is perfect, 0.25 is a coin).`,
    '',
    `Exact solver finished within the app's ${APP_SOLVER_BUDGET_MS / 1000} s budget (all rounds): ${withinAppBudget(records)
      .map((b) => `${b.workers} workers ${b.within} of ${b.n} (95 % ${pct(b.low)} – ${pct(b.high)})`)
      .join('; ')}.`,
    '',
  ];
  return lines.join('\n');
}

export function renderHtml(records: readonly RoundRecord[]): string {
  const charts = claimSeries(records)
    .map(({ claim, points }) => bandChart(`${claim.id}: ${claim.source}`, points, { low: claim.low, high: claim.high }, (v) => (claim.metric === 'skill' ? v.toFixed(2) : pct(v))))
    .join('');
  const sizes = [...new Set(records.flatMap((r) => r.solver.map((c) => c.workers)))].sort((a, b) => a - b);
  const solverCharts = sizes
    .map((w) => {
      const points = records.map((r) => {
        const ms = r.solver.filter((c) => c.workers === w).map((c) => c.ms);
        return { round: r.round, mean: ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length), low: Math.min(...ms), high: Math.max(...ms) };
      });
      return bandChart(`Auto-assign, ${w} workers: milliseconds per week (budget 10 s)`, points, { low: 0, high: 10_000 }, (v) => `${Math.round(v)} ms`);
    })
    .join('');
  const brier = records.map((r, i) => {
    const b = brierScore(records.slice(0, i + 1).flatMap((x) => x.checks));
    return { round: r.round, mean: b, low: b, high: b };
  });
  const table = renderMarkdown(records)
    .split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('|---'))
    .map((l, i) => `<tr>${l.split('|').slice(1, -1).map((c) => (i === 0 ? `<th>${esc(c.trim())}</th>` : `<td>${esc(c.trim())}</td>`)).join('')}</tr>`)
    .join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Equipara QA: predictions vs reality</title>
<style>
.viz-root{color-scheme:light;--surface-1:#fff;--text-primary:#191919;--text-secondary:#666;--series-1:#257de0;--band:#e8e8e8;--grid:#d0d0d0}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;--surface-1:#191919;--text-primary:#efefef;--text-secondary:#9c9c9c;--series-1:#338ced;--band:#2e2e2e;--grid:#444}}
body{margin:0}.viz-root{background:var(--surface-1);color:var(--text-primary);font:14px/1.45 system-ui,sans-serif;padding:24px;min-height:100vh}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}p{color:var(--text-secondary);max-width:70ch}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
figure{margin:0}figcaption{font-size:12px;color:var(--text-secondary);margin-bottom:4px}svg{width:100%;height:auto}
.band{fill:var(--band)}.ci{stroke:var(--series-1);stroke-width:2;stroke-linecap:round}.dot{fill:var(--series-1);stroke:var(--surface-1);stroke-width:2}
.line{fill:none;stroke:var(--series-1);stroke-width:2;opacity:.5}.axis{stroke:var(--grid)}.tick{fill:var(--text-secondary);font-size:11px}.hit{fill:transparent}
table{border-collapse:collapse;font-size:12px}td,th{border-bottom:1px solid var(--grid);padding:4px 8px;text-align:left}
</style></head><body><div class="viz-root">
<h1>Predictions vs reality</h1>
<p>Each round scores the forecaster and the auto-assign solver on series and instances nobody has seen. Grey bands are the project's stated claims, written before the first round; dots are the pooled mean over every round so far, lines its interval (whole series resampled, Bonferroni over the round's checks). X axis: round.</p>
<h2>Forecast claims</h2><div class="grid">${charts}</div>
<h2>Solver time on fresh instances</h2><div class="grid">${solverCharts}</div>
<h2>How well the rounds predicted their own checks</h2><div class="grid">${bandChart('Brier score, cumulative (lower is better; 0.25 is a coin)', brier, { low: 0, high: 0.1 }, (v) => v.toFixed(3))}</div>
<h2>Table</h2><table>${table}</table>
</div></body></html>
`;
}
