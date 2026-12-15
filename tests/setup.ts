import '../src/utils/bigint';
// Тесты используют отдельную БД. По умолчанию — studywrite_test на локальном Postgres.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://studywrite:studywrite@localhost:5432/studywrite_test?schema=public';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
