import type { User } from '@prisma/client';
import type { Context } from 'telegraf';
import type { Container } from '../container';

export type Ctx = Context & { match?: RegExpExecArray };

export interface BotDeps {
  c: Container;
}

export function getUser(ctx: Context): User {
  const u = (ctx.state as { user?: User }).user;
  if (!u) throw new Error('Пользователь не определён (userContext middleware не отработал)');
  return u;
}
