const http = require('http');
const os = require('os');
const { loadConfig } = require('./config');
const { createPool } = require('./config/database');
const { runMigrations } = require('./db/migrate');
const { PgChatRepository } = require('./repositories/chatRepository');
const { createRedisPubSub } = require('./services/pubsubService');
const { createRedisPresence } = require('./services/presenceService');
const { createRedisUserLifecycle } = require('./services/userLifecycleService');
const { createApp } = require('./app');
const { attachWebSocket } = require('./websocket/wsServer');

async function waitForDatabase(pool, attempts = 30) {
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      if (i === attempts) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main() {
  const config = loadConfig();
  const instanceId = process.env.INSTANCE_ID || os.hostname();
  const pool = createPool(config.databaseUrl);

  await waitForDatabase(pool);
  if (config.runMigrations) await runMigrations(pool);

  const pubsub = createRedisPubSub(config.redisUrl);
  const presence = createRedisPresence(config.redisUrl);
  const userLifecycle = createRedisUserLifecycle(config.redisUrl);
  const chatRepository = new PgChatRepository(pool, instanceId);
  const { app, chatService } = createApp({
    config,
    chatRepository,
    pubsub,
    presence,
    readinessCheck: () => pool.query('SELECT 1'),
    instanceId,
    isUserDeleted: userLifecycle.isDeleted,
  });

  const server = http.createServer(app);
  let wss;
  const cleanupDeletedUser = async (userId) => {
    await chatRepository.deleteUserData(userId);
    await presence.clearUser(userId);
    if (wss) for (const client of wss.clients) {
      if (client.user?.id === userId) client.close(4003, 'Account deleted');
    }
  };

  userLifecycle.onDeleted(cleanupDeletedUser);
  userLifecycle.onUpdated(async (userId, user) => {
    if (!user?.username && !Object.prototype.hasOwnProperty.call(user || {}, 'avatarUrl')) return;
    if (user?.username) await chatRepository.updateUserSnapshot(userId, user.username);
    const profile = {
      id: userId,
      ...(user?.username ? { username: user.username } : {}),
      ...(Object.prototype.hasOwnProperty.call(user || {}, 'avatarUrl') ? { avatarUrl: user.avatarUrl || null, avatarUpdatedAt: user.avatarUpdatedAt || null } : {}),
    };
    for (const client of wss?.clients || []) {
      if (client.user?.id === userId && user?.username) client.user.username = user.username;
      if (client.readyState === 1) client.send(JSON.stringify({ type: 'profile_updated', user: profile }));
    }
  });

  wss = attachWebSocket({
    server,
    jwtConfig: config.jwt,
    chatService,
    pubsub,
    presence,
    isUserDeleted: userLifecycle.isDeleted,
    instanceId,
  });

  await userLifecycle.start();
  await userLifecycle.syncDeletedUsers();

  server.listen(config.port, () => console.log(`[chat-service:${instanceId}] escutando na porta ${config.port}`));

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[chat-service] ${signal} recebido, encerrando...`);
    // server.close() só termina quando todas as conexões fecham: WebSockets abertos o seguravam até o timeout.
    // Fechar com 1001 (going away) faz o front-end reconectar em outra réplica imediatamente.
    for (const client of wss.clients) client.close(1001, 'Server shutting down');
    wss.close();
    server.close(async () => {
      try {
        await Promise.all([pubsub.close(), presence.close(), userLifecycle.close()]);
        await pool.end();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => server.closeAllConnections?.(), 3000).unref();
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => console.error('[chat-service] unhandledRejection', err));
}

main().catch((err) => {
  console.error('[chat-service] falha ao iniciar', err);
  process.exit(1);
});
