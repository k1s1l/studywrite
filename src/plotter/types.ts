/** Геометрия плоттера: миллиметры, начало координат — левый верхний угол листа, ось Y вниз (как в SVG). */
export type Point = [number, number];

export interface PlotPath {
  points: Point[];
  closed?: boolean;
}

export interface PlotPageGeometry {
  index: number; // с 0
  widthMm: number;
  heightMm: number;
  paths: PlotPath[];
}

export type Severity = 'blocking' | 'warning';

/** Причина ручной проверки. blocking — автоматическая обработка невозможна без решения человека. */
export interface ReviewReason {
  code: string;
  severity: Severity;
  message: string;
  page?: number; // с 1
}

export interface PageAnalysis {
  page: number; // с 1
  widthMm: number;
  heightMm: number;
  pathCount: number;
  textOps: number;
  objectOps: number;
  outOfBounds: number;
}

export interface FileAnalysis {
  kind: 'pdf' | 'docx' | 'png' | 'jpg';
  pageCount: number | null;
  pages: PageAnalysis[];
  reasons: ReviewReason[];
  /** true — все страницы целиком состоят из векторных траекторий, ручная проверка не требуется */
  autoPlottable: boolean;
  /** геометрия страниц (только для PDF), для превью/экспорта/печати */
  geometry: PlotPageGeometry[];
}

export interface PaperSpec {
  widthMm: number;
  heightMm: number;
  marginMm: number;
}
