import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaClient } from '@prisma/client';
import { Telegraf, Telegram } from 'telegraf';
import { seed } from '../prisma/seed';
import { createBot } from '../src/bot/createBot';
import { loadConfig, type AppConfig } from '../src/config/env';
import { createContainer, type Container } from '../src/container';
import { MockPlotterAdapter } from '../src/plotter/MockPlotterAdapter';

export const ADMIN_TG_ID = 9001;
export const ADMIN_PASSWORD = 'correct horse battery';

export const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } });

export async function resetDb(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE "SupportMessage","PlotJob","OrderStatusHistory","ResultPhoto","OrderFile","Order","UserSession","User","Service","Category","Tariff","VolumeTier","HandProfile" RESTART IDENTITY CASCADE`,
  );
  await seed(prisma);
}

export async function makeConfig(over: Record<string, string> = {}): Promise<AppConfig> {
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-test-'));
  return loadConfig({
    DATABASE_URL: process.env.DATABASE_URL!,
    UPLOAD_DIR: uploadDir,
    ADMIN_TELEGRAM_IDS: String(ADMIN_TG_ID),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD_HASH: bcrypt.hashSync(ADMIN_PASSWORD, 4),
    JWT_SECRET: 'x'.repeat(40),
    MAX_FILE_SIZE_MB: '1',
    LOG_LEVEL: 'silent',
    RATE_LIMIT_MAX: '1000',
    ...over,
  } as NodeJS.ProcessEnv);
}

export interface Harness {
  c: Container;
  bot: Telegraf;
  calls: { method: string; payload: any }[];
  adapter: MockPlotterAdapter;
  /** отправленные пользователю тексты (sendMessage + editMessageText) */
  texts(chatId?: number): string[];
  say(userId: number, text: string, name?: string): Promise<void>;
  tap(userId: number, data: string, name?: string): Promise<void>;
  sendDocument(userId: number, doc: { name: string; mime: string; size?: number; data: Buffer }): Promise<void>;
  sendPhoto(userId: number, data: Buffer): Promise<void>;
  files: Map<string, Buffer>;
}

/** Бот с подменённым Telegram API: все исходящие вызовы записываются, сеть не используется. */
export async function makeHarness(configOver: Record<string, string> = {}): Promise<Harness> {
  const config = await makeConfig({ BOT_TOKEN: '123456:TEST-TOKEN', ...configOver });
  const calls: Harness['calls'] = [];
  const files = new Map<string, Buffer>();
  const adapter = new MockPlotterAdapter({ msPerPath: 0 });
  let mid = 1000;
  const fakeApi = (async (method: string, payload: any) => {
    calls.push({ method, payload });
    if (method === 'getFile') return { file_id: payload.file_id, file_path: `files/${payload.file_id}` };
    if (method.startsWith('send')) return { message_id: ++mid, chat: { id: payload?.chat_id }, date: 0 };
    return true;
  }) as any;
  // один «клиент Telegram» для уведомлений и бота: все исходящие вызовы попадают в общий журнал
  const tg = new Telegram(config.botToken);
  tg.callApi = fakeApi;
  const c = createContainer(config, { sender: tg, adapter });
  const runner = createBot(c, config.botToken);
  runner.telegram.callApi = fakeApi;
  runner.botInfo = { id: 1, is_bot: true, first_name: 'SW', username: 'sw_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false } as any;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.href ?? input);
    const m = /\/file\/bot[^/]+\/files\/(.+)$/.exec(url);
    if (m && files.has(m[1])) {
      const buf = files.get(m[1])!;
      return new Response(new Uint8Array(buf), { status: 200, headers: { 'content-length': String(buf.length) } });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  let uid = 1;
  const from = (id: number, name = 'Student') => ({ id, is_bot: false, first_name: name, username: `user${id}` });
  const chat = (id: number) => ({ id, type: 'private', first_name: 'Student' });
  // Telegraf создаёт новый Telegram-клиент на каждое обновление, поэтому подменяем метод на прототипе
  // перед каждым обновлением (тесты выполняются последовательно).
  const send = (update: object) => {
    (Telegram.prototype as any).callApi = fakeApi;
    return runner.handleUpdate({ update_id: uid++, ...update } as any);
  };

  return {
    c,
    bot: runner,
    calls,
    adapter,
    files,
    texts(chatId) {
      return calls
        .filter((x) => ['sendMessage', 'editMessageText'].includes(x.method) && (chatId === undefined || Number(x.payload.chat_id) === chatId))
        .map((x) => String(x.payload.text));
    },
    async say(userId, text, name) {
      const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
      await send({ message: { message_id: uid, date: 0, chat: chat(userId), from: from(userId, name), text, entities } });
    },
    async tap(userId, data, name) {
      await send({
        callback_query: {
          id: String(uid),
          from: from(userId, name),
          chat_instance: 'ci',
          data,
          message: { message_id: 500, date: 0, chat: chat(userId), from: { id: 1, is_bot: true, first_name: 'SW' }, text: 'x' },
        },
      });
    },
    async sendDocument(userId, doc) {
      const fileId = `doc${uid}`;
      files.set(fileId, doc.data);
      await send({
        message: {
          message_id: uid, date: 0, chat: chat(userId), from: from(userId),
          document: { file_id: fileId, file_unique_id: fileId, file_name: doc.name, mime_type: doc.mime, file_size: doc.size ?? doc.data.length },
        },
      });
    },
    async sendPhoto(userId, data) {
      const fileId = `ph${uid}`;
      files.set(fileId, data);
      await send({
        message: {
          message_id: uid, date: 0, chat: chat(userId), from: from(userId),
          photo: [{ file_id: fileId, file_unique_id: fileId, width: 800, height: 600, file_size: data.length }],
        },
      });
    },
  };
}

// ── генераторы тестовых файлов ──────────────────────────────
export const A4 = { w: 595.28, h: 841.89 };

export async function makePdf(opts: { pages?: number; text?: boolean; lines?: boolean; outOfBounds?: boolean; size?: [number, number] } = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = doc.addPage(opts.size ?? [A4.w, A4.h]);
    if (opts.lines ?? true) {
      page.drawRectangle({ x: 80, y: 600, width: 200, height: 100, borderWidth: 1 });
      page.drawLine({ start: { x: 80, y: 500 }, end: { x: 300, y: 560 }, thickness: 1 });
    }
    if (opts.outOfBounds) page.drawLine({ start: { x: 5, y: 5 }, end: { x: 300, y: 5 }, thickness: 1 });
    if (opts.text) page.drawText('Hello', { x: 100, y: 400, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

// 1×1 PNG и минимальный JPEG
export const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const JPG_MIN = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
