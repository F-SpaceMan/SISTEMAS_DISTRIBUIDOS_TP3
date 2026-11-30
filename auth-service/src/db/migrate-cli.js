const { loadConfig } = require('../config');
const { createPool } = require('../config/database');
const { runMigrations } = require('./migrate');

(async () => {
  const pool = createPool(loadConfig().databaseUrl);
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
