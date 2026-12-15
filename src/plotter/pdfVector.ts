import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream, type PDFStream } from 'pdf-lib';
import type { PlotPath, Point } from './types';

const PT_TO_MM = 25.4 / 72;
const MAX_STREAM_BYTES = 30 * 1024 * 1024;
const MAX_POINTS = 2_000_000;
const BEZIER_STEPS = 16;

export interface ExtractedPdfPage {
  widthMm: number;
  heightMm: number;
  rotation: number;
  paths: PlotPath[];
  textOps: number;
  /** Do (изображения/формы), inline-изображения, шейдинги — всё, что мы не превращаем в траектории */
  objectOps: number;
  truncated: boolean;
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function mult(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

type Token = { k: 'num'; v: number } | { k: 'op'; v: string } | { k: 'other' };

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

/** Минимальный токенайзер content stream PDF (достаточный для операторов путей). */
function* tokenize(s: string): Generator<Token> {
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (WS.has(c)) {
      i++;
      continue;
    }
    if (c === 0x25 /* % */) {
      while (i < n && s.charCodeAt(i) !== 10 && s.charCodeAt(i) !== 13) i++;
      continue;
    }
    if (c === 0x28 /* ( */) {
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        const ch = s.charCodeAt(i);
        if (ch === 0x5c) i += 2;
        else {
          if (ch === 0x28) depth++;
          else if (ch === 0x29) depth--;
          i++;
        }
      }
      yield { k: 'other' };
      continue;
    }
    if (c === 0x3c /* < */) {
      if (s.charCodeAt(i + 1) === 0x3c) {
        i += 2;
      } else {
        while (i < n && s.charCodeAt(i) !== 0x3e) i++;
        i++;
      }
      yield { k: 'other' };
      continue;
    }
    if (c === 0x3e /* > */) {
      i += s.charCodeAt(i + 1) === 0x3e ? 2 : 1;
      continue;
    }
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) {
      i++;
      yield { k: 'other' };
      continue;
    }
    if (c === 0x2f /* / */) {
      i++;
      while (i < n && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++;
      yield { k: 'other' };
      continue;
    }
    let j = i;
    while (j < n && !WS.has(s.charCodeAt(j)) && !DELIM.has(s.charCodeAt(j))) j++;
    const word = s.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      yield { k: 'num', v: Number(word) };
    } else {
      if (word === 'BI') {
        // inline-изображение: пропускаем бинарные данные до EI
        const m = /\sEI(?=\s|$)/.exec(s.slice(i));
        i = m ? i + m.index + m[0].length : n;
      }
      yield { k: 'op', v: word };
    }
  }
}

function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point): Point[] {
  const out: Point[] = [];
  for (let s = 1; s <= BEZIER_STEPS; s++) {
    const t = s / BEZIER_STEPS;
    const u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

/** Извлекает векторные траектории из content stream одной страницы (координаты — в пунктах PDF, y вверх). */
export function parseContentStream(
  content: string,
  toMm: (x: number, y: number) => Point,
): { paths: PlotPath[]; textOps: number; objectOps: number; truncated: boolean } {
  const paths: PlotPath[] = [];
  let textOps = 0;
  let objectOps = 0;
  let totalPoints = 0;
  let truncated = false;

  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  const nums: number[] = [];

  let sub: Point[] = []; // текущий подпуть (в мм)
  let pending: PlotPath[] = [];
  let cur: Point | null = null; // текущая точка в мм
  let start: Point | null = null;

  const tx = (x: number, y: number): Point => toMm(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]);
  const flush = (closed = false) => {
    if (sub.length >= 2) pending.push({ points: sub, closed });
    sub = [];
  };
  const paint = (close: boolean) => {
    if (close && sub.length) {
      if (start) sub.push(start);
      flush(true);
    } else flush();
    for (const p of pending) {
      totalPoints += p.points.length;
      if (totalPoints > MAX_POINTS) {
        truncated = true;
        break;
      }
      paths.push(p);
    }
    pending = [];
    cur = null;
    start = null;
  };

  for (const tok of tokenize(content)) {
    if (truncated) break;
    if (tok.k === 'num') {
      nums.push(tok.v);
      if (nums.length > 64) nums.shift();
      continue;
    }
    if (tok.k === 'other') {
      nums.length = 0;
      continue;
    }
    const a = nums.slice(-6);
    switch (tok.v) {
      case 'q':
        stack.push(ctm);
        break;
      case 'Q':
        ctm = stack.pop() ?? IDENTITY;
        break;
      case 'cm':
        if (a.length === 6) ctm = mult(a as Matrix, ctm);
        break;
      case 'm':
        if (a.length >= 2) {
          flush();
          cur = tx(a[a.length - 2], a[a.length - 1]);
          start = cur;
          sub = [cur];
        }
        break;
      case 'l':
        if (a.length >= 2 && cur) {
          cur = tx(a[a.length - 2], a[a.length - 1]);
          sub.push(cur);
        }
        break;
      case 'c':
      case 'v':
      case 'y': {
        if (!cur) break;
        const v = nums.slice(-(tok.v === 'c' ? 6 : 4));
        const p0 = cur;
        let p1: Point, p2: Point, p3: Point;
        if (tok.v === 'c' && v.length === 6) {
          p1 = tx(v[0], v[1]);
          p2 = tx(v[2], v[3]);
          p3 = tx(v[4], v[5]);
        } else if (tok.v === 'v' && v.length === 4) {
          p1 = p0;
          p2 = tx(v[0], v[1]);
          p3 = tx(v[2], v[3]);
        } else if (tok.v === 'y' && v.length === 4) {
          p1 = tx(v[0], v[1]);
          p3 = tx(v[2], v[3]);
          p2 = p3;
        } else break;
        sub.push(...flattenCubic(p0, p1, p2, p3));
        cur = p3;
        break;
      }
      case 'h':
        if (sub.length && start) {
          sub.push(start);
          flush(true);
          cur = start;
          sub = [start];
        }
        break;
      case 're':
        if (a.length === 4) {
          flush();
          const [x, y, w, h] = a;
          const p = [tx(x, y), tx(x + w, y), tx(x + w, y + h), tx(x, y + h)];
          pending.push({ points: [...p, p[0]], closed: true });
          cur = p[0];
          start = p[0];
        }
        break;
      case 'S':
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
        paint(false);
        break;
      case 's':
      case 'b':
      case 'b*':
        paint(true);
        break;
      case 'n':
        sub = [];
        pending = [];
        cur = null;
        start = null;
        break;
      case 'Tj':
      case 'TJ':
      case "'":
      case '"':
        textOps++;
        break;
      case 'Do':
      case 'sh':
      case 'BI':
        objectOps++;
        break;
      default:
        break;
    }
    nums.length = 0;
  }
  return { paths, textOps, objectOps, truncated };
}

async function pageContent(doc: PDFDocument, contents: PDFStream | PDFArray | undefined): Promise<string> {
  if (!contents) return '';
  const streams: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = doc.context.lookup(contents.get(i));
      if (s) streams.push(s as PDFStream);
    }
  } else streams.push(contents);
  let total = 0;
  const chunks: string[] = [];
  for (const s of streams) {
    const bytes = s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : (s as any).getUnencodedContents?.();
    if (!bytes) continue;
    total += bytes.length;
    if (total > MAX_STREAM_BYTES) throw new Error('Слишком большое содержимое страницы');
    chunks.push(Buffer.from(bytes).toString('latin1'));
  }
  return chunks.join('\n');
}

export async function extractPdfPages(data: Uint8Array): Promise<ExtractedPdfPage[]> {
  const doc = await PDFDocument.load(data, { updateMetadata: false });
  const out: ExtractedPdfPage[] = [];
  for (const page of doc.getPages()) {
    const box = page.getMediaBox();
    const rotation = page.getRotation().angle % 360;
    const content = await pageContent(doc, page.node.Contents());
    const toMm = (x: number, y: number): Point => [(x - box.x) * PT_TO_MM, (box.y + box.height - y) * PT_TO_MM];
    const parsed = parseContentStream(content, toMm);
    out.push({
      widthMm: box.width * PT_TO_MM,
      heightMm: box.height * PT_TO_MM,
      rotation,
      ...parsed,
    });
  }
  return out;
}
