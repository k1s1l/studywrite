import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../database/prisma';
import { logger } from '../utils/logger';
import { REQUIRED_PAGES } from './charset';
import { decodePhoto, readTemplatePage, TemplateReadError, type PageResult } from './extract';
import { buildProfile, loadProfile, type HandProfileData, type LoadedProfile } from './profile';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { zipSync } from 'fflate';
import { photographPage, type Surface } from './photo';
import { pagesToPdf, renderAlphabetSheet, renderText, type RenderOptions } from './render';
import { renderTemplatePdf } from './template';

export class HandError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export interface PhotoReport {
  file: string;
  ok: boolean;
  page?: number;
  letters?: number;
  empty?: number;
  error?: string;
}

export interface ProfileInfo {
  id: string;
  glyphCount: number;
  pages: number[];
  missing: string[];
  complete: boolean;
  createdAt: Date;
}

const STALE_DAYS = 180;
const CACHE_SIZE = 20;

/** Почерк клиентов сайта: распознавание шаблона, хранение, письмо текста. */
export class HandwritingService {
  private readonly dir: string;
  private readonly cache = new Map<string, LoadedProfile>();
  private templatePdf: Promise<Uint8Array> | null = null;

  constructor(
    private readonly db: Db,
    uploadDir: string,
  ) {
    this.dir = path.join(uploadDir, 'handwriting');
  }

  templatePdfBytes(): Promise<Uint8Array> {
    this.templatePdf ??= renderTemplatePdf().catch((e) => {
      this.templatePdf = null;
      throw e;
    });
    return this.templatePdf;
  }

  private file(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HandError('Почерк не знайдено', 404);
    return path.join(this.dir, `${id}.json`);
  }

  private static hash(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /** Распознаёт фото; ошибки по отдельным фото возвращает в отчёте, а не бросает. */
  async readPhotos(photos: { name: string; data: Buffer }[]): Promise<{ pages: PageResult[]; report: PhotoReport[] }> {
    const pages: PageResult[] = [];
    const report: PhotoReport[] = [];
    for (const p of photos) {
      try {
        const r = readTemplatePage(await decodePhoto(p.data));
        pages.push(r);
        report.push({ file: p.name, ok: true, page: r.page + 1, letters: r.glyphs.length, empty: r.empty.length });
      } catch (e) {
        if (!(e instanceof TemplateReadError)) logger.error({ err: e }, 'handwriting: photo failed');
        report.push({ file: p.name, ok: false, error: e instanceof TemplateReadError ? e.message : 'Не вдалося обробити фото' });
      }
    }
    return { pages, report };
  }

  private toInfo(id: string, data: HandProfileData, createdAt: Date): ProfileInfo {
    const complete = [...Array(REQUIRED_PAGES).keys()].every((p) => data.pages.includes(p));
    return { id, glyphCount: data.glyphs.length, pages: data.pages.map((p) => p + 1), missing: data.missing, complete, createdAt };
  }

  async create(photos: { name: string; data: Buffer }[], consent: boolean): Promise<{ info: ProfileInfo | null; token: string | null; report: PhotoReport[] }> {
    if (!consent) throw new HandError('Підтвердіть, що це ваш власний почерк');
    const { pages, report } = await this.readPhotos(photos);
    if (!pages.length) return { info: null, token: null, report };
    const data = await buildProfile(pages);
    const token = crypto.randomBytes(24).toString('base64url');
    const row = await this.db.handProfile.create({
      data: {
        tokenHash: HandwritingService.hash(token),
        glyphCount: data.glyphs.length,
        pages: data.pages,
        missing: data.missing,
        consentAt: new Date(),
      },
    });
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.file(row.id), JSON.stringify(data));
    logger.info({ profile: row.id, glyphs: data.glyphs.length }, 'handwriting: profile created');
    return { info: this.toInfo(row.id, data, row.createdAt), token, report };
  }

  private async authorize(id: string, token: string) {
    this.file(id); // проверка формата id
    const row = await this.db.handProfile.findUnique({ where: { id } });
    const ok =
      !!row &&
      typeof token === 'string' &&
      crypto.timingSafeEqual(Buffer.from(row.tokenHash, 'hex'), Buffer.from(HandwritingService.hash(token), 'hex'));
    if (!row || !ok) throw new HandError('Почерк не знайдено', 404);
    return row;
  }

  private async readData(id: string): Promise<HandProfileData> {
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as HandProfileData;
    } catch {
      throw new HandError('Почерк не знайдено', 404);
    }
  }

  private async loaded(id: string): Promise<LoadedProfile> {
    const hit = this.cache.get(id);
    if (hit) {
      this.cache.delete(id);
      this.cache.set(id, hit);
      return hit;
    }
    const p = await loadProfile(await this.readData(id));
    this.cache.set(id, p);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return p;
  }

  async info(id: string, token: string): Promise<ProfileInfo> {
    const row = await this.authorize(id, token);
    return this.toInfo(id, await this.readData(id), row.createdAt);
  }

  async addPages(id: string, token: string, photos: { name: string; data: Buffer }[]): Promise<{ info: ProfileInfo; report: PhotoReport[] }> {
    const row = await this.authorize(id, token);
    const { pages, report } = await this.readPhotos(photos);
    let data = await this.readData(id);
    if (pages.length) {
      data = await buildProfile(pages, data);
      await fs.writeFile(this.file(id), JSON.stringify(data));
      this.cache.delete(id);
      await this.db.handProfile.update({
        where: { id },
        data: { glyphCount: data.glyphs.length, pages: data.pages, missing: data.missing, lastUsedAt: new Date() },
      });
    }
    return { info: this.toInfo(id, data, row.createdAt), report };
  }

  async alphabet(id: string, token: string): Promise<Buffer> {
    await this.authorize(id, token);
    return renderAlphabetSheet(await this.loaded(id));
  }

  async render(
    id: string,
    token: string,
    text: string,
    opts: Partial<RenderOptions>,
    output: 'preview' | 'pdf' | 'images',
    look: { style: 'flat' | 'photo'; surface: Surface } = { style: 'flat', surface: 'wood' },
  ) {
    await this.authorize(id, token);
    if (!text.trim()) throw new HandError('Введіть текст');
    const profile = await this.loaded(id);
    const r = renderText(profile, text, opts);
    const final = output === 'preview' ? r.pages.slice(0, 5) : r.pages;
    const photo = look.style === 'photo';
    const seed = opts.seed ?? 1;
    const shots: Canvas[] = photo
      ? final.map((c, i) => photographPage(c, { surface: look.surface, seed: seed + i, notebook: opts.format === 'notebook' }))
      : final;
    await this.db.handProfile.update({
      where: { id },
      data: { lastUsedAt: new Date(), ...(output !== 'preview' ? { renderCount: { increment: 1 }, pageCount: { increment: r.pages.length } } : {}) },
    });
    const meta = { missing: r.missing, truncated: r.truncated, pages: r.pages.length };
    if (output === 'pdf') {
      return { kind: 'pdf' as const, pdf: await pagesToPdf(shots, photo ? 'photo' : (opts.format ?? 'a4')), ...meta };
    }
    if (output === 'images') {
      const jpgs = await Promise.all(shots.map((c) => c.encode('jpeg', photo ? 86 : 90)));
      if (jpgs.length === 1) return { kind: 'jpg' as const, data: jpgs[0], ...meta };
      const files = Object.fromEntries(jpgs.map((b, i) => [`storinka-${i + 1}.jpg`, [new Uint8Array(b), { level: 0 }] as [Uint8Array, { level: 0 }]]));
      return { kind: 'zip' as const, data: Buffer.from(zipSync(files)), ...meta };
    }
    const previews: string[] = [];
    for (const c of shots) {
      const small = createCanvas(1000, Math.round((c.height * 1000) / c.width));
      small.getContext('2d').drawImage(c, 0, 0, small.width, small.height);
      previews.push(`data:image/jpeg;base64,${(await small.encode('jpeg', 82)).toString('base64')}`);
    }
    return { kind: 'preview' as const, previews, ...meta };
  }

  async remove(id: string, token: string): Promise<void> {
    await this.authorize(id, token);
    await this.db.handProfile.delete({ where: { id } });
    await fs.rm(this.file(id), { force: true });
    this.cache.delete(id);
  }

  /** Удаляет почерки, которыми не пользовались полгода. */
  async purgeStale(now = new Date()): Promise<number> {
    const before = new Date(now.getTime() - STALE_DAYS * 86_400_000);
    const stale = await this.db.handProfile.findMany({ where: { lastUsedAt: { lt: before } }, select: { id: true } });
    for (const { id } of stale) {
      await this.db.handProfile.delete({ where: { id } });
      await fs.rm(this.file(id), { force: true });
      this.cache.delete(id);
    }
    return stale.length;
  }
}
