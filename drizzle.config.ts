import { defineConfig } from 'drizzle-kit';

const rawUrl = process.env.DATABASE_URL || 'file:./data/app.db';
const dbPath = rawUrl.startsWith('file:') ? rawUrl.slice(5) : rawUrl;

export default defineConfig({
  schema: './server/src/database/schema.ts',
  out: './server/src/database/migrations',
  dialect: 'sqlite',
  dbCredentials: {
    url: dbPath,
  },
});
