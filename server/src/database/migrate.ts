import {
  createDatabaseConnection,
  runMigrations,
  seedInitialData,
} from './index.ts';

async function main(): Promise<void> {
  const conn = createDatabaseConnection();
  await runMigrations(conn);
  await seedInitialData(conn);
  await conn.close();
  console.log(`Database migrations and seed completed (${conn.driver}).`);
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
