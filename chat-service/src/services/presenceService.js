const DEFAULT_TTL_SECONDS = 90;
const DEFAULT_PREFIX = 'chat:presence';

function makeKey(prefix, userId) {
  return `${prefix}:user:${userId}`;
}
function makeLastSeenKey(prefix, userId) {
  return `${prefix}:last-seen:${userId}`;
}

function createRedisPresence(redisUrl, { RedisClient, ttlSeconds = DEFAULT_TTL_SECONDS, prefix = DEFAULT_PREFIX, logger = console } = {}) {
  const RedisImpl = RedisClient || require('ioredis');
  const client = new RedisImpl(redisUrl);
  client.on('error', (err) => logger.error('[redis:presence]', err.message));

  async function touch(userId, connectionId) {
    const now = Date.now();
    const expiresAt = now + ttlSeconds * 1000;
    const key = makeKey(prefix, userId);
    await client.multi()
      .zadd(key, expiresAt, connectionId)
      .expire(key, ttlSeconds + 15)
      .set(makeLastSeenKey(prefix, userId), new Date(now).toISOString())
      .exec();
  }

  return {
    async connect(userId, connectionId) {
      await touch(userId, connectionId);
    },

    async touch(userId, connectionId) {
      await touch(userId, connectionId);
    },

    async disconnect(userId, connectionId) {
      const key = makeKey(prefix, userId);
      const now = Date.now();
      await client.zrem(key, connectionId);
      await client.zremrangebyscore(key, '-inf', now);
      const remaining = await client.zcard(key);
      await client.set(makeLastSeenKey(prefix, userId), new Date(now).toISOString());
      if (remaining === 0) await client.expire(key, 15);
    },

    async clearUser(userId) {
      await client.del(makeKey(prefix, userId), makeLastSeenKey(prefix, userId));
    },

    async getStatus(userId) {
      const key = makeKey(prefix, userId);
      const now = Date.now();
      await client.zremrangebyscore(key, '-inf', now);
      const connections = await client.zcard(key);
      const lastSeen = await client.get(makeLastSeenKey(prefix, userId));
      return { userId, online: connections > 0, lastSeen: lastSeen || null };
    },

    async close() {
      await client.quit();
    },
  };
}

function createInMemoryPresence({ ttlMs = DEFAULT_TTL_SECONDS * 1000, now = () => Date.now() } = {}) {
  const connections = new Map(); // userId -> Map(connectionId -> expiresAt)
  const lastSeen = new Map();

  function cleanup(userId) {
    const nowMs = now();
    const set = connections.get(userId);
    if (!set) return;
    for (const [connectionId, expiresAt] of set) {
      if (expiresAt <= nowMs) set.delete(connectionId);
    }
    if (set.size === 0) connections.delete(userId);
  }

  return {
    async connect(userId, connectionId) {
      const nowMs = now();
      cleanup(userId);
      if (!connections.has(userId)) connections.set(userId, new Map());
      connections.get(userId).set(connectionId, nowMs + ttlMs);
      lastSeen.set(userId, new Date(nowMs).toISOString());
    },
    async touch(userId, connectionId) {
      const nowMs = now();
      cleanup(userId);
      if (!connections.has(userId)) connections.set(userId, new Map());
      connections.get(userId).set(connectionId, nowMs + ttlMs);
      lastSeen.set(userId, new Date(nowMs).toISOString());
    },
    async disconnect(userId, connectionId) {
      cleanup(userId);
      const set = connections.get(userId);
      if (set) {
        set.delete(connectionId);
        if (set.size === 0) connections.delete(userId);
      }
      lastSeen.set(userId, new Date(now()).toISOString());
    },
    async clearUser(userId) {
      await client.del(makeKey(prefix, userId), makeLastSeenKey(prefix, userId));
    },

    async clearUser(userId) {
      connections.delete(userId);
      lastSeen.delete(userId);
    },

    async getStatus(userId) {
      cleanup(userId);
      const set = connections.get(userId);
      return { userId, online: Boolean(set && set.size), lastSeen: lastSeen.get(userId) || null };
    },
    async close() {},
  };
}

module.exports = { createRedisPresence, createInMemoryPresence, DEFAULT_TTL_SECONDS };
