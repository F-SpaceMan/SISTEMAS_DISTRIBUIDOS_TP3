const os = require('os');
const { loadConfig } = require('./config');
const { createPool } = require('./config/database');
const { runMigrations } = require('./db/migrate');
const { PgUserRepository } = require('./repositories/userRepository');
const { createAvatarStorage } = require('./services/avatarStorage');
const { createRedisUserLifecycle } = require('./services/userLifecycleService');
const { createApp } = require('./app');

async function waitForDatabase(pool, attempts = 30) {
  for (let i = 1; i <= attempts; i++) {
    try { await pool.query('SELECT 1'); return; }
    catch (err) {
      if (i === attempts) throw err;
      console.log(`[db] aguardando banco (${i}/${attempts})...`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main() {
  const config = loadConfig();
  const instanceId = process.env.INSTANCE_ID || os.hostname();
  const pool = createPool(config.databaseUrl);
  const avatarStorage = createAvatarStorage(config.avatarDir);
  const userLifecycle = createRedisUserLifecycle(config.redisUrl);

  await waitForDatabase(pool);
  if (config.runMigrations) await runMigrations(pool);
  await avatarStorage.ensure();

  const app = createApp({
    config,
    userRepository: new PgUserRepository(pool),
    avatarStorage,
    userLifecycle,
    readinessCheck: () => pool.query('SELECT 1'),
    instanceId,
  });

  const server = app.listen(config.port, () => console.log(`[auth-service:${instanceId}] escutando na porta ${config.port}`));

  const shutdown = (signal) => {
    console.log(`[auth-service] ${signal} recebido, encerrando...`);
    server.close(async () => {
      await Promise.all([userLifecycle.close(), pool.end()]);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[auth-service] falha ao iniciar', err);
  process.exit(1);
});
