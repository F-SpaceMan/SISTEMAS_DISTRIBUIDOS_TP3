const { loadConfig } = require('../../src/config');

describe('loadConfig', () => {
  test('defaults de desenvolvimento', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ env: 'development', port: 3000, runMigrations: true });
    expect(c.jwt.expiresInSeconds).toBe(3600);
  });

  test('produção exige JWT_SECRET', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
  });

  test('produção rejeita secret de desenvolvimento', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'dev-only-secret-change-me' })).toThrow();
  });

  test('lê variáveis do ambiente', () => {
    const c = loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'x', PORT: '4000', JWT_EXPIRES_IN_SECONDS: '60', RUN_MIGRATIONS: 'false' });
    expect(c).toMatchObject({ port: 4000, runMigrations: false });
    expect(c.jwt.expiresInSeconds).toBe(60);
  });
});
