-- Новая модель цен: пакеты объёма + доплаты за страницу с таблицами/рисунками/графиками.
-- Обычная страница теперь считается по пакетам, тариф PLAIN больше не нужен.
DELETE FROM "Tariff" WHERE "code" = 'PLAIN';

-- AlterEnum
BEGIN;
CREATE TYPE "TariffCode_new" AS ENUM ('TABLES', 'SCHEMES', 'GRAPHS');
ALTER TABLE "Tariff" ALTER COLUMN "code" TYPE "TariffCode_new" USING ("code"::text::"TariffCode_new");
ALTER TYPE "TariffCode" RENAME TO "TariffCode_old";
ALTER TYPE "TariffCode_new" RENAME TO "TariffCode";
DROP TYPE "public"."TariffCode_old";
COMMIT;

-- CreateTable
CREATE TABLE "VolumeTier" (
    "id" SERIAL NOT NULL,
    "minPages" INTEGER NOT NULL,
    "priceMinor" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolumeTier_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VolumeTier_minPages_key" ON "VolumeTier"("minPages");


-- Прайс StudyWrite (цены в копейках)
INSERT INTO "VolumeTier" ("minPages", "priceMinor", "updatedAt") VALUES
  (1, 2000, NOW()), (5, 9000, NOW()), (10, 16000, NOW()), (15, 22000, NOW()), (20, 28000, NOW()), (30, 40000, NOW());

INSERT INTO "Tariff" ("code", "name", "description", "priceMinor", "updatedAt") VALUES
  ('TABLES', 'Оформление таблиц', 'Доплата за страницу с таблицами', 2000, NOW()),
  ('SCHEMES', 'Геометрические рисунки', 'Доплата за страницу с чертежами и рисунками', 3000, NOW()),
  ('GRAPHS', 'Графики и схемы', 'Доплата за страницу с графиками и схемами', 3000, NOW())
ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name", "description" = EXCLUDED."description", "priceMinor" = EXCLUDED."priceMinor", "updatedAt" = NOW();
