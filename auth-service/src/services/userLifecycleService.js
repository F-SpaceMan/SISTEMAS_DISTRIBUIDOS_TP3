const Redis = require('ioredis');

const DELETED_USERS_SET = 'auth:deleted-users';
const CHANNEL = 'auth:user-events';

function createRedisUserLifecycle(redisUrl, { RedisClient = Redis, logger = console } = {}) {
  const client = new RedisClient(redisUrl);
  client.on('error', (err) => logger.error('[redis:user-lifecycle]', err.message));

  return {
    async isDeleted(userId) {
      return (await client.sismember(DELETED_USERS_SET, userId)) === 1;
    },

    async markDeleted(userId) {
      await client.sadd(DELETED_USERS_SET, userId);
    },

    async unmarkDeleted(userId) {
      await client.srem(DELETED_USERS_SET, userId);
    },

    async publishDeleted(userId) {
      await client.publish(CHANNEL, JSON.stringify({ type: 'user_deleted', userId }));
    },

    async publishUpdated(userId, user) {
      await client.publish(CHANNEL, JSON.stringify({ type: 'user_updated', userId, user }));
    },

    async close() {
      await client.quit();
    },
  };
}

module.exports = { createRedisUserLifecycle, DELETED_USERS_SET, CHANNEL };
