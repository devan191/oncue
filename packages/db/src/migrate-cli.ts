import { existsSync } from 'node:fs';
import { migrate } from './migrate.ts';

for (const file of ['.env', '../../.env']) if (existsSync(file)) process.loadEnvFile(file);
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env first.');
  process.exit(1);
}
await migrate(url, process.env.MIGRATIONS_DIR);
console.log('Database is up to date.');
