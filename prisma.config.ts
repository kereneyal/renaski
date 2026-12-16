// The Prisma CLI's configuration (Prisma 7, ADR 1071). Only the CLI reads it —
// development, CI, Docker and `npm start`'s `migrate deploy` — never the app,
// and the desktop payload carries neither it nor the CLI (ADR 1069).
//
// Prisma 7 no longer reads `.env` itself; Prisma 6 did, so this file does,
// quietly and without overriding a variable already set. An empty address is
// allowed so that `prisma generate` runs where no database exists (the image
// build, `npm ci`): a command that needs one fails with Prisma's own words.
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'prisma/config';

loadDotenv({ quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
