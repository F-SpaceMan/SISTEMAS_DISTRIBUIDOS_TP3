const { EventEmitter } = require('events');
const { createRedisPubSub, createInMemoryPubSub, CHANNEL } = require('../../src/services/pubsubService');

class FakeRedis extends EventEmitter {
  constructor(url) { super(); this.url = url; this.published = []; FakeRedis.instances.push(this); }
  subscribe(ch, cb) { this.channel = ch; cb && cb(null); }
  async publish(ch, msg) { this.published.push([ch, msg]); return 1; }
  async quit() { this.quitted = true; }
}
FakeRedis.instances = [];

const logger = () => ({ error: jest.fn() });
beforeEach(() => { FakeRedis.instances = []; });

describe('createRedisPubSub', () => {
  test('usa duas conexões (pub e sub) e assina o canal chat:events', () => {
    createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: logger() });
    expect(FakeRedis.instances).toHaveLength(2);
    expect(FakeRedis.instances[1].channel).toBe(CHANNEL);
  });

  test('publish serializa { targetUserIds, payload } no canal', async () => {
    const ps = createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: logger() });
    await ps.publish(['u1'], { type: 'message_received' });
    expect(FakeRedis.instances[0].published).toEqual([[CHANNEL, JSON.stringify({ targetUserIds: ['u1'], payload: { type: 'message_received' } })]]);
  });

  test('evento recebido é entregue a todos os handlers; unsubscribe remove', () => {
    const ps = createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: logger() });
    const a = jest.fn(); const b = jest.fn();
    const off = ps.onEvent(a); ps.onEvent(b);
    const sub = FakeRedis.instances[1];
    const raw = JSON.stringify({ targetUserIds: ['u'], payload: { n: 1 } });
    sub.emit('message', CHANNEL, raw);
    expect(a).toHaveBeenCalledWith({ targetUserIds: ['u'], payload: { n: 1 } });
    off();
    sub.emit('message', CHANNEL, raw);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  test('ignora outros canais e JSON inválido sem lançar', () => {
    const log = logger();
    const ps = createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: log });
    const h = jest.fn(); ps.onEvent(h);
    const sub = FakeRedis.instances[1];
    sub.emit('message', 'outro', '{}');
    expect(() => sub.emit('message', CHANNEL, '{quebrado')).not.toThrow();
    expect(h).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalled();
  });

  test('handler que lança não impede a entrega aos demais', () => {
    const log = logger();
    const ps = createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: log });
    const ok = jest.fn();
    ps.onEvent(() => { throw new Error('bug'); }); ps.onEvent(ok);
    FakeRedis.instances[1].emit('message', CHANNEL, JSON.stringify({ targetUserIds: [], payload: {} }));
    expect(ok).toHaveBeenCalled();
  });

  test('eventos "error" do Redis são tratados (não derrubam o processo) e close() encerra as duas conexões', async () => {
    const log = logger();
    const ps = createRedisPubSub('redis://x', { RedisClient: FakeRedis, logger: log });
    expect(() => FakeRedis.instances[0].emit('error', new Error('ECONNREFUSED'))).not.toThrow();
    expect(() => FakeRedis.instances[1].emit('error', new Error('ECONNREFUSED'))).not.toThrow();
    await ps.close();
    expect(FakeRedis.instances.every((i) => i.quitted)).toBe(true);
  });
});

describe('createInMemoryPubSub', () => {
  test('entrega publish aos handlers e permite cancelar', async () => {
    const ps = createInMemoryPubSub();
    const h = jest.fn();
    const off = ps.onEvent(h);
    await ps.publish(['a'], { x: 1 });
    expect(h).toHaveBeenCalledWith({ targetUserIds: ['a'], payload: { x: 1 } });
    off();
    await ps.publish(['a'], { x: 2 });
    expect(h).toHaveBeenCalledTimes(1);
  });
});
