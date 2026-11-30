const { createPasswordService } = require('../../src/services/passwordService');

describe('passwordService', () => {
  const svc = createPasswordService({ rounds: 4 });

  test('hash não é o texto puro e tem formato bcrypt', async () => {
    const hash = await svc.hash('senha1234');
    expect(hash).not.toContain('senha1234');
    expect(hash).toMatch(/^\$2[aby]\$/);
  });

  test('mesmo password gera hashes diferentes (salt)', async () => {
    expect(await svc.hash('senha1234')).not.toBe(await svc.hash('senha1234'));
  });

  test('verify aceita a senha correta', async () => {
    const hash = await svc.hash('senha1234');
    expect(await svc.verify('senha1234', hash)).toBe(true);
  });

  test('verify rejeita senha incorreta', async () => {
    const hash = await svc.hash('senha1234');
    expect(await svc.verify('outra1234', hash)).toBe(false);
  });
});
