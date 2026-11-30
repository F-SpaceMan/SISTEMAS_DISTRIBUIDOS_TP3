const Redis = require('ioredis');

const DELETED_USERS_SET = 'auth:deleted-users';
const CHANNEL = 'auth:user-events';

function createRedisUserLifecycle(redisUrl, { RedisClient = Redis, logger = console } = {}) {
  const command = new RedisClient(redisUrl);
  const sub = new RedisClient(redisUrl);
  const deletedHandlers = new Set();
  const updatedHandlers = new Set();
  let started = false;

  command.on('error', (err) => logger.error('[redis:user-lifecycle]', err.message));
  sub.on('error', (err) => logger.error('[redis:user-lifecycle:sub]', err.message));

  async function handle(raw) {
    let event;
    try { event = JSON.parse(raw); }
    catch (err) { logger.error('[redis:user-lifecycle] evento inválido:', err.message); return; }
    if (!event?.userId) return;
    const handlers = event.type === 'user_deleted' ? deletedHandlers : event.type === 'user_updated' ? updatedHandlers : null;
    if (!handlers) return;
    for (const handler of handlers) {
      try { await handler(event.userId, event.user || null); }
      catch (err) { logger.error('[user-lifecycle] handler falhou:', err.message); }
    }
  }

  return {
    async start() {
      if (started) return;
      started = true;
      sub.on('message', (channel, raw) => { if (channel === CHANNEL) void handle(raw); });
      await sub.subscribe(CHANNEL);
    },

    async isDeleted(userId) {
      return (await command.sismember(DELETED_USERS_SET, userId)) === 1;
    },

    onDeleted(handler) {
      deletedHandlers.add(handler);
      return () => deletedHandlers.delete(handler);
    },

    onUpdated(handler) {
      updatedHandlers.add(handler);
      return () => updatedHandlers.delete(handler);
    },

    async syncDeletedUsers() {
      const ids = await command.smembers(DELETED_USERS_SET);
      for (const id of ids) {
        for (const handler of deletedHandlers) {
          try { await handler(id); }
          catch (err) { logger.error('[user-lifecycle] sync de usuário removido falhou:', err.message); }
        }
      }
      return ids.length;
    },

    async close() {
      await Promise.all([command.quit(), sub.quit()]);
    },
  };
}

module.exports = { createRedisUserLifecycle, CHANNEL, DELETED_USERS_SET };
