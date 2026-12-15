import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  // токены и секреты никогда не попадают в логи
  redact: { paths: ['*.token', '*.password', 'req.headers.cookie', 'req.headers.authorization'], censor: '[hidden]' },
});
export type Logger = typeof logger;
