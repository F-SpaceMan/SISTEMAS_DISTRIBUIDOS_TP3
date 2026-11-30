const { createRedisUserLifecycle } = require('../../src/services/userLifecycleService');

class FakeRedis {
  static sets = new Set();
  static published = [];
  on() {}
  async sismember(_set, id) { return FakeRedis.sets.has(id) ? 1 : 0; }
  async sadd(_set, id) { FakeRedis.sets.add(id); }
  async srem(_set, id) { FakeRedis.sets.delete(id); }
  async publish(_channel, raw) { FakeRedis.published.push(JSON.parse(raw)); }
  async quit() {}
}

describe('userLifecycleService', () => {
  beforeEach(() => { FakeRedis.sets.clear(); FakeRedis.published = []; });
  test('marca, consulta e publica exclusão', async () => {
    const svc = createRedisUserLifecycle('redis://fake', { RedisClient: FakeRedis, logger: { error: jest.fn() } });
    await svc.markDeleted('u1');
    expect(await svc.isDeleted('u1')).toBe(true);
    await svc.publishDeleted('u1');
    expect(FakeRedis.published[0]).toEqual({ type: 'user_deleted', userId: 'u1' });
    await svc.unmarkDeleted('u1');
    expect(await svc.isDeleted('u1')).toBe(false);
    await svc.close();
  });

  test('publica atualização de username', async () => {
    const svc = createRedisUserLifecycle('redis://fake', { RedisClient: FakeRedis, logger: { error: jest.fn() } });
    await svc.publishUpdated('u1', { id: 'u1', username: 'novo' });
    expect(FakeRedis.published[0]).toEqual({ type: 'user_updated', userId: 'u1', user: { id: 'u1', username: 'novo' } });
    await svc.close();
  });
});
