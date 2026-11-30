const { createAuthService } = require('../../src/services/authService');
const { createPasswordService } = require('../../src/services/passwordService');
const { createTokenService } = require('../../src/services/tokenService');
const { InMemoryUserRepository } = require('../../src/repositories/inMemoryUserRepository');

function setup() {
  const repo = new InMemoryUserRepository();
  const tokenService = createTokenService({ secret: 's', issuer: 'auth-service', expiresInSeconds: 60 });
  const passwordService = createPasswordService({ rounds: 4 });
  return { repo, tokenService, svc: createAuthService({ userRepository: repo, passwordService, tokenService }) };
}
const data = { username: 'ana', email: 'ana@example.com', password: 'senha1234' };

describe('authService.register', () => {
  test('cadastro válido persiste com hash e não vaza senha', async () => {
    const { svc, repo } = setup();
    const user = await svc.register(data);
    expect(user).toMatchObject({ username: 'ana', email: 'ana@example.com' });
    expect(user.passwordHash).toBeUndefined();
    expect(JSON.stringify(user)).not.toContain('senha1234');

    const stored = await repo.findByUsername('ana');
    expect(stored.passwordHash).not.toBe('senha1234');
    expect(stored.passwordHash).toMatch(/^\$2/);
  });

  test('username duplicado (case-insensitive) → 409 USERNAME_TAKEN', async () => {
    const { svc } = setup();
    await svc.register(data);
    await expect(svc.register({ ...data, username: 'ANA', email: 'outro@example.com' })).rejects.toMatchObject({
      status: 409,
      code: 'USERNAME_TAKEN',
    });
  });

  test('email duplicado → 409 EMAIL_TAKEN', async () => {
    const { svc } = setup();
    await svc.register(data);
    await expect(svc.register({ ...data, username: 'outra' })).rejects.toMatchObject({
      status: 409,
      code: 'EMAIL_TAKEN',
    });
  });
});

describe('authService.login', () => {
  test('login por username devolve token válido', async () => {
    const { svc, tokenService } = setup();
    const created = await svc.register(data);
    const res = await svc.login({ login: 'ana', password: 'senha1234' });
    expect(res).toMatchObject({ tokenType: 'Bearer', expiresIn: 60 });
    expect(tokenService.verify(res.token)).toMatchObject({ id: created.id, username: 'ana' });
  });

  test('login por e-mail (case-insensitive)', async () => {
    const { svc } = setup();
    await svc.register(data);
    const res = await svc.login({ login: 'ANA@example.com', password: 'senha1234' });
    expect(res.user.username).toBe('ana');
  });

  test('senha incorreta → 401 INVALID_CREDENTIALS', async () => {
    const { svc } = setup();
    await svc.register(data);
    await expect(svc.login({ login: 'ana', password: 'errada123' })).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
    });
  });

  test('usuário inexistente → mesma resposta da senha incorreta', async () => {
    const { svc } = setup();
    await expect(svc.login({ login: 'ninguem', password: 'senha1234' })).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Credenciais inválidas',
    });
  });

  test('resposta de login não contém hash', async () => {
    const { svc } = setup();
    await svc.register(data);
    const res = await svc.login({ login: 'ana', password: 'senha1234' });
    expect(JSON.stringify(res)).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
  });
});

describe('authService.validateToken', () => {
  test('aceita token emitido e rejeita inválido', async () => {
    const { svc } = setup();
    await svc.register(data);
    const { token } = await svc.login({ login: 'ana', password: 'senha1234' });
    expect(svc.validateToken(token).username).toBe('ana');
    expect(() => svc.validateToken('x.y.z')).toThrow(expect.objectContaining({ status: 401 }));
  });
});

describe('userService.updateMe / deleteMe', () => {
  function setupUserService() {
    const repo = new InMemoryUserRepository();
    const tokenService = createTokenService({ secret: 's', issuer: 'auth-service', expiresInSeconds: 60 });
    const passwordService = createPasswordService({ rounds: 4 });
    const lifecycle = { markDeleted: jest.fn(), unmarkDeleted: jest.fn(), publishDeleted: jest.fn(), publishUpdated: jest.fn() };
    const avatarStorage = { remove: jest.fn(), saveDataUrl: jest.fn() };
    const { createUserService } = require('../../src/services/userService');
    const userService = createUserService({ userRepository: repo, passwordService, tokenService, avatarStorage, userLifecycle: lifecycle });
    return { repo, tokenService, lifecycle, userService };
  }

  test('atualiza username/email e emite novo JWT', async () => {
    const { userService, tokenService, repo } = setupUserService();
    const auth = createAuthService({ userRepository: repo, passwordService: createPasswordService({ rounds: 4 }), tokenService });
    const user = await auth.register(data);
    const result = await userService.updateMe({ id: user.id, username: 'ana_nova', email: 'nova@example.com', currentPassword: 'senha1234' });
    expect(result.user).toMatchObject({ username: 'ana_nova', email: 'nova@example.com' });
    expect(tokenService.verify(result.token)).toMatchObject({ id: user.id, username: 'ana_nova' });
  });

  test('exige a senha atual', async () => {
    const { userService, repo, tokenService } = setupUserService();
    const passwordService = createPasswordService({ rounds: 4 });
    const auth = createAuthService({ userRepository: repo, passwordService, tokenService });
    const user = await auth.register(data);
    await expect(userService.updateMe({ id: user.id, username: 'outra', currentPassword: 'errada123' }))
      .rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
  });

  test('troca a senha por hash', async () => {
    const { userService, repo, tokenService } = setupUserService();
    const passwordService = createPasswordService({ rounds: 4 });
    const auth = createAuthService({ userRepository: repo, passwordService, tokenService });
    const user = await auth.register(data);
    await userService.updateMe({ id: user.id, currentPassword: 'senha1234', newPassword: 'novasenha9' });
    const stored = await repo.findById(user.id);
    expect(stored.passwordHash).not.toBe('novasenha9');
    await expect(passwordService.verify('novasenha9', stored.passwordHash)).resolves.toBe(true);
  });

  test('deleteMe marca, remove e publica o evento', async () => {
    const { userService, repo, lifecycle, tokenService } = setupUserService();
    const passwordService = createPasswordService({ rounds: 4 });
    const auth = createAuthService({ userRepository: repo, passwordService, tokenService });
    const user = await auth.register(data);
    await expect(userService.deleteMe({ id: user.id, currentPassword: 'senha1234' })).resolves.toEqual({ deleted: true });
    expect(lifecycle.markDeleted).toHaveBeenCalledWith(user.id);
    expect(lifecycle.publishDeleted).toHaveBeenCalledWith(user.id);
    expect(await repo.findById(user.id)).toBeNull();
  });
});
