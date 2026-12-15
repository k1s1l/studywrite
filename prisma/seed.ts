import { PrismaClient } from '@prisma/client';
import { seed } from '../src/database/seed';

export { seed };

if (require.main === module) {
  const prisma = new PrismaClient();
  seed(prisma)
    .then(() => console.log('✔ Справочники заполнены'))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
