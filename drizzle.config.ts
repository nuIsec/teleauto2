import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './server/src/database/schema.ts',
  out: './server/src/database/migrations',
  dialect: 'mysql',
  dbCredentials: {
    host: process.env.DATABASE_HOST || '127.0.0.1',
    port: Number(process.env.DATABASE_PORT || 3306),
    user: process.env.DATABASE_USER || 'root',
    password: process.env.DATABASE_PASSWORD || '',
    database: process.env.DATABASE_NAME || 'app',
  },
});
