import type { PaperSpec, PlotPageGeometry, PlotPath, Point } from './types';

const TOL_MM = 0.5;

export function printableArea(paper: PaperSpec) {
  return {
    minX: paper.marginMm,
    minY: paper.marginMm,
    maxX: paper.widthMm - paper.marginMm,
    maxY: paper.heightMm - paper.marginMm,
  };
}

export function isOutOfBounds(path: PlotPath, paper: PaperSpec): boolean {
  const a = printableArea(paper);
  return path.points.some(([x, y]) => x < a.minX - TOL_MM || x > a.maxX + TOL_MM || y < a.minY - TOL_MM || y > a.maxY + TOL_MM);
}

/**
 * Оптимизация порядка траекторий (жадный ближайший сосед, с разворотом пути),
 * чтобы сократить холостые перемещения пера. Геометрия самих путей не меняется.
 */
export function optimizeOrder(paths: PlotPath[]): PlotPath[] {
  const left = paths.filter((p) => p.points.length >= 2);
  const out: PlotPath[] = [];
  let pos: Point = [0, 0];
  // O(n²) допустимо до нескольких тысяч путей; дальше сохраняем исходный порядок
  if (left.length > 5000) return left;
  while (left.length) {
    let best = 0;
    let bestRev = false;
    let bestD = Infinity;
    for (let i = 0; i < left.length; i++) {
      const pts = left[i].points;
      const d0 = dist2(pos, pts[0]);
      const d1 = left[i].closed ? Infinity : dist2(pos, pts[pts.length - 1]);
      if (d0 < bestD) {
        bestD = d0;
        best = i;
        bestRev = false;
      }
      if (d1 < bestD) {
        bestD = d1;
        best = i;
        bestRev = true;
      }
    }
    const [p] = left.splice(best, 1);
    const pts = bestRev ? [...p.points].reverse() : p.points;
    out.push({ points: pts, closed: p.closed });
    pos = pts[pts.length - 1];
  }
  return out;
}

function dist2(a: Point, b: Point): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
}

const f = (n: number) => Number(n.toFixed(3));

function pathD(p: PlotPath): string {
  return p.points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${f(x)} ${f(y)}`).join(' ') + (p.closed ? ' Z' : '');
}

/** SVG страницы в миллиметрах: траектории, область печати и подсветка элементов за её пределами. */
export function pageToSvg(page: PlotPageGeometry, paper: PaperSpec, opts: { guides?: boolean } = {}): string {
  const guides = opts.guides ?? true;
  const a = printableArea(paper);
  const ok: string[] = [];
  const bad: string[] = [];
  for (const p of page.paths) (isOutOfBounds(p, paper) ? bad : ok).push(`<path d="${pathD(p)}"/>`);
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(page.widthMm)}mm" height="${f(page.heightMm)}mm" viewBox="0 0 ${f(page.widthMm)} ${f(page.heightMm)}">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    guides
      ? `<rect x="${a.minX}" y="${a.minY}" width="${f(a.maxX - a.minX)}" height="${f(a.maxY - a.minY)}" fill="none" stroke="#9db7ff" stroke-width="0.3" stroke-dasharray="2 2"/>`
      : '',
    `<g fill="none" stroke="#111" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">${ok.join('')}</g>`,
    bad.length ? `<g fill="none" stroke="#e5484d" stroke-width="0.5" stroke-linecap="round">${bad.join('')}</g>` : '',
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');
}
