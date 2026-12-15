import { imageSize } from 'image-size';
import type { FileKind } from '../utils/files';
import { extractPdfPages } from './pdfVector';
import { isOutOfBounds, optimizeOrder } from './svg';
import type { FileAnalysis, PageAnalysis, PaperSpec, PlotPageGeometry, ReviewReason } from './types';

export interface PreflightInput {
  kind: FileKind;
  data: Buffer;
  /** число страниц, заявленное в заказе */
  orderedPages: number;
  /** заказ содержит чертежи / графики / таблицы */
  hasMathContent: boolean;
  paper: PaperSpec;
}

const SIZE_TOL_MM = 1.5;
const pageList = (pages: number[]) => {
  const shown = pages.slice(0, 10).join(', ');
  return pages.length > 10 ? `${shown} … (всего ${pages.length})` : shown;
};

/**
 * Анализ файла перед печатью. Ничего не «исправляет» и не угадывает: если файл нельзя корректно
 * превратить в траектории, причина записывается в reasons и заказ уходит на ручную проверку.
 */
export async function analyzeFile(input: PreflightInput): Promise<FileAnalysis> {
  const reasons: ReviewReason[] = [];
  let analysis: FileAnalysis;

  switch (input.kind) {
    case 'pdf':
      analysis = await analyzePdf(input, reasons);
      break;
    case 'png':
    case 'jpg':
      analysis = analyzeRaster(input, reasons);
      break;
    case 'docx':
      reasons.push({
        code: 'DOCX_NEEDS_CONVERSION',
        severity: 'blocking',
        message: 'DOCX не содержит готовых траекторий: вёрстка зависит от шрифтов и редактора. Нужна ручная проверка или конвертация в PDF.',
      });
      analysis = { kind: 'docx', pageCount: null, pages: [], reasons, autoPlottable: false, geometry: [] };
      break;
  }

  if (analysis.pageCount !== null && analysis.pageCount !== input.orderedPages) {
    reasons.push({
      code: 'PAGE_COUNT_MISMATCH',
      severity: 'blocking',
      message: `В файле ${analysis.pageCount} стр., а в заказе указано ${input.orderedPages}. Уточните у клиента.`,
    });
  }
  if (input.hasMathContent) {
    reasons.push({
      code: 'MATH_CONTENT',
      severity: 'warning',
      message: 'Заказ содержит чертежи, графики или таблицы: перед печатью сверьте координаты, формулы и подписи с оригиналом.',
    });
  }
  analysis.reasons = reasons;
  analysis.autoPlottable = reasons.every((r) => r.severity !== 'blocking');
  return analysis;
}

async function analyzePdf(input: PreflightInput, reasons: ReviewReason[]): Promise<FileAnalysis> {
  let extracted;
  try {
    extracted = await extractPdfPages(new Uint8Array(input.data));
  } catch (e) {
    reasons.push({
      code: 'PDF_UNREADABLE',
      severity: 'blocking',
      message: `PDF не удалось прочитать (${(e as Error).message}). Возможно, файл повреждён или защищён паролем.`,
    });
    return { kind: 'pdf', pageCount: null, pages: [], reasons, autoPlottable: false, geometry: [] };
  }

  const pages: PageAnalysis[] = [];
  const geometry: PlotPageGeometry[] = [];
  const textPages: number[] = [];
  const objectPages: number[] = [];
  const oobPages: number[] = [];
  const sizePages: number[] = [];
  const rotatedPages: number[] = [];
  const landscapePages: number[] = [];
  const blankPages: number[] = [];
  const truncatedPages: number[] = [];

  extracted.forEach((p, i) => {
    const n = i + 1;
    const { paper } = input;
    const sameP = Math.abs(p.widthMm - paper.widthMm) <= SIZE_TOL_MM && Math.abs(p.heightMm - paper.heightMm) <= SIZE_TOL_MM;
    const sameL = Math.abs(p.widthMm - paper.heightMm) <= SIZE_TOL_MM && Math.abs(p.heightMm - paper.widthMm) <= SIZE_TOL_MM;
    if (!sameP && !sameL) sizePages.push(n);
    else if (sameL && !sameP) landscapePages.push(n);
    if (p.rotation !== 0) rotatedPages.push(n);
    if (p.truncated) truncatedPages.push(n);

    const paths = optimizeOrder(p.paths);
    // выходом за область печати считаем и страницы нестандартного размера — геометрию не масштабируем молча
    const oob = paths.filter((pp) => isOutOfBounds(pp, paper)).length;
    if (oob > 0) oobPages.push(n);
    if (p.textOps > 0) textPages.push(n);
    if (p.objectOps > 0) objectPages.push(n);
    if (p.paths.length === 0 && p.textOps === 0 && p.objectOps === 0) blankPages.push(n);

    pages.push({ page: n, widthMm: round(p.widthMm), heightMm: round(p.heightMm), pathCount: paths.length, textOps: p.textOps, objectOps: p.objectOps, outOfBounds: oob });
    geometry.push({ index: i, widthMm: p.widthMm, heightMm: p.heightMm, paths });
  });

  const add = (code: string, severity: ReviewReason['severity'], message: string) => reasons.push({ code, severity, message });
  if (textPages.length)
    add('TEXT_NOT_VECTORIZED', 'blocking', `Страницы с текстом: ${pageList(textPages)}. Текст не преобразуется в рукописные траектории автоматически (нужен подтверждённый рукописный шрифт) — требуется ручная обработка.`);
  if (objectPages.length)
    add('EMBEDDED_OBJECTS', 'blocking', `Страницы со встроенными изображениями/формами/градиентами: ${pageList(objectPages)}. Векторизация не выполняется без проверки.`);
  if (oobPages.length)
    add('OUT_OF_BOUNDS', 'blocking', `Элементы выходят за область печати (поля ${input.paper.marginMm} мм) на страницах: ${pageList(oobPages)}.`);
  if (sizePages.length)
    add('PAGE_SIZE_MISMATCH', 'blocking', `Размер страниц ${pageList(sizePages)} не совпадает с форматом бумаги ${input.paper.widthMm}×${input.paper.heightMm} мм. Масштабирование чертежей без проверки недопустимо.`);
  if (rotatedPages.length)
    add('PAGE_ROTATED', 'blocking', `Страницы повёрнуты через атрибут Rotate: ${pageList(rotatedPages)}. Проверьте ориентацию вручную.`);
  if (truncatedPages.length)
    add('TOO_COMPLEX', 'blocking', `Слишком сложная графика на страницах: ${pageList(truncatedPages)}.`);
  if (landscapePages.length) add('LANDSCAPE', 'warning', `Альбомная ориентация на страницах: ${pageList(landscapePages)}.`);
  if (blankPages.length) add('BLANK_PAGES', 'warning', `Пустые страницы: ${pageList(blankPages)}.`);

  return { kind: 'pdf', pageCount: extracted.length, pages, reasons, autoPlottable: false, geometry };
}

function analyzeRaster(input: PreflightInput, reasons: ReviewReason[]): FileAnalysis {
  let w = 0;
  let h = 0;
  try {
    const dim = imageSize(new Uint8Array(input.data));
    w = dim.width ?? 0;
    h = dim.height ?? 0;
  } catch {
    reasons.push({ code: 'IMAGE_UNREADABLE', severity: 'blocking', message: 'Не удалось определить размеры изображения.' });
  }
  reasons.push({
    code: 'RASTER_NEEDS_VECTORIZATION',
    severity: 'blocking',
    message: 'Растровое изображение: автоматическая векторизация не выполняется, чтобы не исказить формулы и чертежи. Нужна ручная проверка.',
  });
  if (w && h && Math.min(w, h) < 800) {
    reasons.push({ code: 'LOW_RESOLUTION', severity: 'warning', message: `Низкое разрешение изображения (${w}×${h} px) — мелкие символы могут быть неразборчивы.` });
  }
  return {
    kind: input.kind as 'png' | 'jpg',
    pageCount: 1,
    pages: [{ page: 1, widthMm: 0, heightMm: 0, pathCount: 0, textOps: 0, objectOps: 0, outOfBounds: 0 }],
    reasons,
    autoPlottable: false,
    geometry: [],
  };
}

const round = (n: number) => Math.round(n * 10) / 10;
