import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true } as any);

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  BOT_TOKEN: z.string().trim().default(''),
  ADMIN_TELEGRAM_IDS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          if (!/^\d+$/.test(s)) throw new Error(`ADMIN_TELEGRAM_IDS: "${s}" не является числом`);
          return Number(s);
        }),
    ),
  SUPPORT_USERNAME: z.string().trim().default('').transform((v) => v.replace(/^@/, '')),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL обязателен'),

  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  ADMIN_PANEL_URL: z.string().default('http://localhost:3000'),
  SITE_PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  ADMIN_USERNAME: z.string().min(1).default('admin'),
  ADMIN_PASSWORD_HASH: z.string().default(''),
  JWT_SECRET: z.string().default(''),
  COOKIE_SECURE: bool,

  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().max(20).default(20),
  MAX_PAGES_PER_ORDER: z.coerce.number().int().positive().default(200),

  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_WINDOW_SEC: z.coerce.number().positive().default(10),

  PLOTTER_ADAPTER: z.string().default('mock'),
  PLOTTER_AUTORUN: bool,
  PLOTTER_POLL_INTERVAL_SEC: z.coerce.number().positive().default(5),
  PLOTTER_PAPER_WIDTH_MM: z.coerce.number().positive().default(210),
  PLOTTER_PAPER_HEIGHT_MM: z.coerce.number().positive().default(297),
  PLOTTER_MARGIN_MM: z.coerce.number().min(0).default(10),
});

export type Env = z.infer<typeof schema>;

export interface AppConfig {
  env: Env['NODE_ENV'];
  logLevel: Env['LOG_LEVEL'];
  botToken: string;
  adminTelegramIds: number[];
  supportUsername: string;
  databaseUrl: string;
  port: number;
  adminPanelUrl: string;
  /** порт сайта «почерк»; 0 — сайт выключен */
  sitePort: number;
  adminUsername: string;
  adminPasswordHash: string;
  jwtSecret: string;
  cookieSecure: boolean;
  uploadDir: string;
  maxFileSizeBytes: number;
  maxPages: number;
  rateLimit: { max: number; windowMs: number };
  plotter: {
    adapter: string;
    autorun: boolean;
    pollIntervalMs: number;
    paperWidthMm: number;
    paperHeightMm: number;
    marginMm: number;
  };
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Неверная конфигурация окружения:\n${msg}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    botToken: e.BOT_TOKEN,
    adminTelegramIds: e.ADMIN_TELEGRAM_IDS,
    supportUsername: e.SUPPORT_USERNAME,
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    adminPanelUrl: e.ADMIN_PANEL_URL,
    sitePort: e.SITE_PORT,
    adminUsername: e.ADMIN_USERNAME,
    adminPasswordHash: e.ADMIN_PASSWORD_HASH,
    jwtSecret: e.JWT_SECRET,
    cookieSecure: e.COOKIE_SECURE,
    uploadDir: path.resolve(e.UPLOAD_DIR),
    maxFileSizeBytes: Math.floor(e.MAX_FILE_SIZE_MB * 1024 * 1024),
    maxPages: e.MAX_PAGES_PER_ORDER,
    rateLimit: { max: e.RATE_LIMIT_MAX, windowMs: e.RATE_LIMIT_WINDOW_SEC * 1000 },
    plotter: {
      adapter: e.PLOTTER_ADAPTER,
      autorun: e.PLOTTER_AUTORUN,
      pollIntervalMs: e.PLOTTER_POLL_INTERVAL_SEC * 1000,
      paperWidthMm: e.PLOTTER_PAPER_WIDTH_MM,
      paperHeightMm: e.PLOTTER_PAPER_HEIGHT_MM,
      marginMm: e.PLOTTER_MARGIN_MM,
    },
  };
}

/** Проверки, обязательные для запуска админ-панели. */
export function assertAdminConfig(cfg: AppConfig): void {
  const problems: string[] = [];
  if (cfg.jwtSecret.length < 32) problems.push('JWT_SECRET должен быть не короче 32 символов (openssl rand -hex 32)');
  if (!cfg.adminPasswordHash.startsWith('$2')) problems.push('ADMIN_PASSWORD_HASH не задан (npm run admin:hash -- "пароль")');
  if (problems.length) throw new Error(`Админ-панель не может быть запущена:\n  - ${problems.join('\n  - ')}`);
}
