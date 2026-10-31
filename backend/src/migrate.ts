import "dotenv/config";
import { initDb, pool } from "./db";

initDb()
  .then(async () => {
    console.log("Database migrations are up to date");
    await pool.end();
  })
  .catch(async (error) => {
    console.error("Database migration failed", error);
    await pool.end();
    process.exitCode = 1;
  });
