import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { imageSize } from 'image-size';
import { AppError } from '../utils/errors';
import { ALLOWED_EXTENSIONS, extOf, sanitizeFilename, formatBytes, type FileKind } from '../utils/files';

export interface ValidatedFile {
  kind: FileKind;
  ext: string; // нормализованное расширение (jpeg → jpg)
  mime: string;
  sizeBytes: number;
  sha256: string;
}

export interface StoredFile extends ValidatedFile {
  originalName: string;
  storedPath: string; // относительно uploadDir
  detectedPages: number | null;
}

/** Определяет реальный тип по содержимому (magic bytes), а не по расширению. */
export function sniffKind(buf: Buffer): FileKind | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return 'docx'; // уточняется в validateDocx
  return null;
}

function isRealDocx(buf: Buffer): boolean {
  try {
    const files = unzipSync(new Uint8Array(buf), {
      filter: (f) => f.name === '[Content_Types].xml' || f.name === 'word/document.xml',
    });
    return Boolean(files['[Content_Types].xml'] && files['word/document.xml']);
  } catch {
    return false;
  }
}

export class FileService {
  constructor(
    private readonly uploadDir: string,
    private readonly maxBytes: number,
  ) {}

  /** Проверка формата и размера ДО скачивания (по метаданным Telegram). */
  precheck(fileName: string | undefined, mime: string | undefined, size: number | undefined): void {
    const ext = extOf(fileName ?? '');
    const rule = ALLOWED_EXTENSIONS[ext];
    if (!rule) {
      throw new AppError('Неподдерживаемый формат. Допустимы: PDF, DOCX, PNG, JPG.', 'BAD_FORMAT');
    }
    if (mime && !rule.mime.includes(mime) && mime !== 'application/octet-stream') {
      throw new AppError('Тип файла не совпадает с расширением. Допустимы: PDF, DOCX, PNG, JPG.', 'BAD_MIME');
    }
    if (size !== undefined && size > this.maxBytes) {
      throw new AppError(`Файл слишком большой (${formatBytes(size)}). Максимум — ${formatBytes(this.maxBytes)}.`, 'TOO_LARGE');
    }
    if (size !== undefined && size === 0) throw new AppError('Файл пустой.', 'EMPTY');
  }

  /** Полная проверка содержимого. */
  validateContent(fileName: string, buf: Buffer): ValidatedFile {
    if (buf.length === 0) throw new AppError('Файл пустой.', 'EMPTY');
    if (buf.length > this.maxBytes) {
      throw new AppError(`Файл слишком большой (${formatBytes(buf.length)}). Максимум — ${formatBytes(this.maxBytes)}.`, 'TOO_LARGE');
    }
    const ext = extOf(fileName);
    const rule = ALLOWED_EXTENSIONS[ext];
    if (!rule) throw new AppError('Неподдерживаемый формат. Допустимы: PDF, DOCX, PNG, JPG.', 'BAD_FORMAT');
    const sniffed = sniffKind(buf);
    if (!sniffed || sniffed !== rule.kind) {
      throw new AppError('Содержимое файла не соответствует его расширению. Файл отклонён.', 'BAD_CONTENT');
    }
    if (sniffed === 'docx' && !isRealDocx(buf)) {
      throw new AppError('Файл не является корректным документом DOCX.', 'BAD_CONTENT');
    }
    return {
      kind: rule.kind,
      ext: rule.kind === 'jpg' ? 'jpg' : ext,
      mime: rule.mime[0],
      sizeBytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    };
  }

  /** Количество страниц, если его можно надёжно определить. Иначе null (спросим у пользователя). */
  async detectPages(kind: FileKind, buf: Buffer): Promise<number | null> {
    try {
      if (kind === 'pdf') {
        const doc = await PDFDocument.load(new Uint8Array(buf), { ignoreEncryption: false, updateMetadata: false });
        return doc.getPageCount();
      }
      if (kind === 'png' || kind === 'jpg') return 1;
      if (kind === 'docx') return docxPageCount(buf);
    } catch {
      return null;
    }
    return null;
  }

  async store(userId: number, originalName: string, buf: Buffer): Promise<StoredFile> {
    const v = this.validateContent(originalName, buf);
    const detectedPages = await this.detectPages(v.kind, buf);
    const rel = path.join('orders', String(userId), `${crypto.randomUUID()}.${v.ext}`);
    const abs = this.resolve(rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, buf, { mode: 0o640 });
    return { ...v, originalName: sanitizeFilename(originalName), storedPath: rel, detectedPages };
  }

  async storeResultPhoto(orderId: number, originalName: string, buf: Buffer): Promise<{ storedPath: string; originalName: string }> {
    const kind = sniffKind(buf);
    if (kind !== 'png' && kind !== 'jpg') throw new AppError('Фото результата должно быть PNG или JPG.', 'BAD_FORMAT');
    if (buf.length > 10 * 1024 * 1024) throw new AppError('Фото больше 10 МБ.', 'TOO_LARGE');
    try {
      imageSize(new Uint8Array(buf));
    } catch {
      throw new AppError('Файл не является корректным изображением.', 'BAD_CONTENT');
    }
    const rel = path.join('results', String(orderId), `${crypto.randomUUID()}.${kind}`);
    const abs = this.resolve(rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, buf, { mode: 0o640 });
    return { storedPath: rel, originalName: sanitizeFilename(originalName) };
  }

  /** Защита от path traversal: итоговый путь обязан лежать внутри uploadDir. */
  resolve(rel: string): string {
    const abs = path.resolve(this.uploadDir, rel);
    if (abs !== this.uploadDir && !abs.startsWith(this.uploadDir + path.sep)) {
      throw new AppError('Недопустимый путь к файлу', 'BAD_PATH', 400);
    }
    return abs;
  }

  async read(rel: string): Promise<Buffer> {
    return fs.readFile(this.resolve(rel));
  }

  async remove(rel: string): Promise<void> {
    await fs.rm(this.resolve(rel), { force: true });
  }
}

function docxPageCount(buf: Buffer): number | null {
  const files = unzipSync(new Uint8Array(buf), { filter: (f) => f.name === 'docProps/app.xml' });
  const app = files['docProps/app.xml'];
  if (!app) return null;
  const m = /<Pages>(\d+)<\/Pages>/.exec(strFromU8(app));
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}
