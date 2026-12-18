-- CreateTable
CREATE TABLE "HandProfile" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "glyphCount" INTEGER NOT NULL,
    "pages" INTEGER[],
    "missing" TEXT[],
    "consentAt" TIMESTAMP(3) NOT NULL,
    "renderCount" INTEGER NOT NULL DEFAULT 0,
    "pageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HandProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HandProfile_lastUsedAt_idx" ON "HandProfile"("lastUsedAt");

