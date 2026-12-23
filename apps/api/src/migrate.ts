// Run before starting a new version in production: node dist/migrate.js
import { migrate } from '@interject/db/migrate';

const { DATABASE_URL, MIGRATIONS_DIR } = process.env;
if (!DATABASE_URL || !MIGRATIONS_DIR) throw new Error('DATABASE_URL and MIGRATIONS_DIR must be set');
await migrate(DATABASE_URL, MIGRATIONS_DIR);
console.log('Database is up to date.');
