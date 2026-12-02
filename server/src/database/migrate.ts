import { loadConfig } from '../config/env.ts';
import {
  createDatabaseConnection,
  runMigrations,
  seedInitialData,
} from './index.ts';

const cfg = loadConfig();
const conn = createDatabaseConnection(cfg.databasePath);
runMigrations(conn);
seedInitialData(conn);
conn.sqlite.close();

console.log(`SQLite migrations and seed completed at ${cfg.databasePath}`);
