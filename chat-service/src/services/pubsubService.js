const Redis = require('ioredis');

const CHANNEL = 'chat:events';

function createRedisPubSub(redisUrl, { RedisClient = Redis, logger = console } = {}) {
  const pub = new RedisClient(redisUrl);
  const sub = new RedisClient(redisUrl);
  const handlers = new Set();

  // Sem listeners de 'error' o ioredis só loga; com eles controlamos o ruído e a reconexão automática continua.
  pub.on('error', (err) => logger.error('[redis:pub]', err.message));
  sub.on('error', (err) => logger.error('[redis:sub]', err.message));

  sub.subscribe(CHANNEL, (err) => {
    if (err) logger.error('[redis] erro ao assinar canal:', err);
  });

  sub.on('message', (channel, raw) => {
    if (channel !== CHANNEL) return;
    let event;
    try {
      event = JSON.parse(raw);
    } catch (err) {
      logger.error('[redis] falha ao decodificar evento:', err);
      return;
    }
    // Um handler com defeito não pode impedir a entrega aos demais.
    for (const fn of handlers) {
      try {
        fn(event);
      } catch (err) {
        logger.error('[redis] handler de evento falhou:', err);
      }
    }
  });

  return {
    async publish(targetUserIds, payload) {
      await pub.publish(CHANNEL, JSON.stringify({ targetUserIds, payload }));
    },
    onEvent(fn) {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
    async close() {
      await Promise.all([pub.quit(), sub.quit()]);
    },
  };
}

function createInMemoryPubSub() {
  const handlers = new Set();
  return {
    async publish(targetUserIds, payload) {
      for (const fn of handlers) fn({ targetUserIds, payload });
    },
    onEvent(fn) {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
    async close() {},
  };
}

module.exports = { createRedisPubSub, createInMemoryPubSub, CHANNEL };
