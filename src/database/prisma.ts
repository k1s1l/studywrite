import { PrismaClient } from '@prisma/client';

export type Db = PrismaClient;
export function createPrisma(databaseUrl?: string): Db {
  return new PrismaClient(databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined);
}
