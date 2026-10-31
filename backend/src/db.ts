import fs from "node:fs/promises";
import path from "node:path";
import { Pool, PoolClient } from "pg";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function applyMigrations(client: PoolClient) {
  await client.query("SELECT pg_advisory_lock(hashtext('reachinbox:migrations'))");
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const migrationDirectory = path.resolve(__dirname, "../migrations");
    const files = (await fs.readdir(migrationDirectory))
      .filter((file) => /^\d+_.+\.sql$/.test(file))
      .sort();

    for (const file of files) {
      const alreadyApplied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE version=$1",
        [file]
      );
      if (alreadyApplied.rowCount) continue;

      const sql = await fs.readFile(path.join(migrationDirectory, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`Applied database migration ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('reachinbox:migrations'))");
  }
}

export async function initDb() {
  const client = await pool.connect();
  try {
    await applyMigrations(client);
    await client.query(`
      INSERT INTO senders (user_id, email, display_name)
      SELECT u.id, u.email, u.name FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM senders s WHERE s.user_id = u.id)
      ON CONFLICT (user_id, email) DO NOTHING
    `);
  } finally {
    client.release();
  }
}
