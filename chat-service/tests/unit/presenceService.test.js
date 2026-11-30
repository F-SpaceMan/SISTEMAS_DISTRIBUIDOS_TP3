const { createInMemoryPresence } = require('../../src/services/presenceService');

const ALICE = '11111111-1111-4111-8111-111111111111';

function clock() {
  let value = 1_700_000_000_000;
  return {
    now: () => value,
    advance(ms) { value += ms; },
  };
}

describe('presenceService — presença distribuída por usuário', () => {
  test('um usuário com uma conexão fica online e offline ao desconectar', async () => {
    const p = createInMemoryPresence({ now: clock().now });
    await p.connect(ALICE, 'c1');
    expect(await p.getStatus(ALICE)).toMatchObject({ userId: ALICE, online: true });
    await p.disconnect(ALICE, 'c1');
    expect(await p.getStatus(ALICE)).toMatchObject({ userId: ALICE, online: false });
  });

  test('duas abas não tornam o usuário offline quando só uma fecha', async () => {
    const p = createInMemoryPresence();
    await p.connect(ALICE, 'c1');
    await p.connect(ALICE, 'c2');
    await p.disconnect(ALICE, 'c1');
    expect((await p.getStatus(ALICE)).online).toBe(true);
    await p.disconnect(ALICE, 'c2');
    expect((await p.getStatus(ALICE)).online).toBe(false);
  });

  test('heartbeat renova TTL e uma conexão esquecida expira', async () => {
    const c = clock();
    const p = createInMemoryPresence({ now: c.now, ttlMs: 1000 });
    await p.connect(ALICE, 'c1');
    c.advance(900);
    await p.touch(ALICE, 'c1');
    c.advance(900);
    expect((await p.getStatus(ALICE)).online).toBe(true);
    c.advance(1100);
    expect((await p.getStatus(ALICE)).online).toBe(false);
  });
});
