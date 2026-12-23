import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate as run } from 'drizzle-orm/node-postgres/migrator';
import { connect } from './client.ts';

export async function migrate(url: string, folder = fileURLToPath(new URL('../migrations', import.meta.url))) {
  const handle = connect(url, { max: 1 });
  try {
    // Several instances may start together; only one should migrate at a time.
    await handle.db.execute(sql`select pg_advisory_lock(727274)`);
    await run(handle.db, { migrationsFolder: folder });
    await handle.db.execute(sql`select pg_advisory_unlock(727274)`);
  } finally {
    await handle.close();
  }
}
