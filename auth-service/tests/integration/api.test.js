const request = require('supertest');
const { buildTestApp, validUser } = require('../helpers');
const { InMemoryUserRepository } = require('../../src/repositories/inMemoryUserRepository');

async function registerAndLogin(app, n = 1) {
  const u = validUser(n);
  const reg = await request(app).post('/auth/register').send(u);
  const login = await request(app).post('/auth/login').send({ login: u.username, password: u.password });
  return { u, id: reg.body.user.id, token: login.body.token };
}

describe('POST /auth/register', () => {
  test('201 com perfil sem senha/hash', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/auth/register').send(validUser());
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: 'user1', email: 'user1@example.com' });
    expect(res.body.user.id).toBeDefined();
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
  });

  test('409 username duplicado', async () => {
    const { app } = buildTestApp();
    await request(app).post('/auth/register').send(validUser());
    const res = await request(app).post('/auth/register').send({ ...validUser(), email: 'x@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('USERNAME_TAKEN');
  });

  test('409 e-mail duplicado', async () => {
    const { app } = buildTestApp();
    await request(app).post('/auth/register').send(validUser());
    const res = await request(app).post('/auth/register').send({ ...validUser(), username: 'outro' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  test('400 senha fraca com detalhes por campo', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/auth/register').send({ ...validUser(), password: 'curta' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].field).toBe('password');
  });

  test('400 campos ausentes', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/auth/register').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d) => d.field).sort()).toEqual(['email', 'password', 'username']);
  });

  test('400 JSON malformado', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/auth/register').set('Content-Type', 'application/json').send('{ruim');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  test('413 corpo grande demais', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/auth/register').send({ username: 'a'.repeat(20000) });
    expect(res.status).toBe(413);
  });
});

describe('POST /auth/login', () => {
  test('200 com token JWT por username e por e-mail', async () => {
    const { app } = buildTestApp();
    const u = validUser();
    await request(app).post('/auth/register').send(u);

    const a = await request(app).post('/auth/login').send({ login: u.username, password: u.password });
    const b = await request(app).post('/auth/login').send({ login: u.email, password: u.password });
    for (const res of [a, b]) {
      expect(res.status).toBe(200);
      expect(res.body.token.split('.')).toHaveLength(3);
      expect(res.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 3600 });
    }
  });

  test('401 senha incorreta e usuário inexistente têm a mesma resposta', async () => {
    const { app } = buildTestApp();
    const u = validUser();
    await request(app).post('/auth/register').send(u);
    const wrong = await request(app).post('/auth/login').send({ login: u.username, password: 'errada123' });
    const ghost = await request(app).post('/auth/login').send({ login: 'fantasma', password: 'errada123' });
    expect(wrong.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(wrong.body).toEqual(ghost.body);
  });

  test('400 sem campos', async () => {
    const { app } = buildTestApp();
    expect((await request(app).post('/auth/login').send({})).status).toBe(400);
  });
});

describe('autenticação e rotas protegidas', () => {
  test('GET /auth/me devolve o perfil próprio (com e-mail)', async () => {
    const { app } = buildTestApp();
    const { token, id } = await registerAndLogin(app);
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id, email: 'user1@example.com' });
  });

  test.each([['/users'], ['/users/11111111-1111-4111-8111-111111111111'], ['/auth/me']])('401 sem token em %s', async (path) => {
    const { app } = buildTestApp();
    const res = await request(app).get(path);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('MISSING_TOKEN');
  });

  test('401 com token inválido', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/users').set('Authorization', 'Bearer abc.def.ghi');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });
});

describe('CRUD do próprio usuário', () => {
  test('PATCH /users/me atualiza perfil e devolve novo token', async () => {
    const { app } = buildTestApp();
    const { id, token } = await registerAndLogin(app);
    const res = await request(app)
      .patch('/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ username: 'usuario_novo', currentPassword: 'senha1234' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id, username: 'usuario_novo' });
    expect(res.body.token).toBeDefined();
  });

  test('PATCH /users/me rejeita senha atual incorreta', async () => {
    const { app } = buildTestApp();
    const { token } = await registerAndLogin(app);
    const res = await request(app).patch('/users/me').set('Authorization', `Bearer ${token}`).send({ username: 'outro', currentPassword: 'errada123' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
  });

  test('DELETE /users/me remove a conta e exige senha', async () => {
    const { app } = buildTestApp();
    const { id, token } = await registerAndLogin(app);
    expect((await request(app).delete('/users/me').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'errada123' })).status).toBe(401);
    const deleted = await request(app).delete('/users/me').set('Authorization', `Bearer ${token}`).send({ currentPassword: 'senha1234' });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: true });
    expect((await request(app).get(`/users/${id}`).set('Authorization', `Bearer ${token}`)).status).toBe(404);
  });
});

describe('GET /users e /users/:id', () => {
  test('perfil público não expõe e-mail, senha nem hash', async () => {
    const { app } = buildTestApp();
    const a = await registerAndLogin(app, 1);
    const b = await registerAndLogin(app, 2);

    const res = await request(app).get(`/users/${b.id}`).set('Authorization', `Bearer ${a.token}`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.user).sort()).toEqual(['createdAt', 'id', 'username']);
  });

  test('404 para usuário inexistente e 400 para id inválido', async () => {
    const { app } = buildTestApp();
    const { token } = await registerAndLogin(app);
    const h = { Authorization: `Bearer ${token}` };
    expect((await request(app).get('/users/11111111-1111-4111-8111-111111111111').set(h)).status).toBe(404);
    expect((await request(app).get('/users/abc').set(h)).status).toBe(400);
  });

  test('lista com paginação, busca por prefixo e sem dados sensíveis', async () => {
    const { app } = buildTestApp();
    let token;
    for (let i = 1; i <= 5; i++) token = (await registerAndLogin(app, i)).token;
    const h = { Authorization: `Bearer ${token}` };

    const all = await request(app).get('/users').set(h);
    expect(all.body.pagination).toEqual({ limit: 20, offset: 0, total: 5 });
    expect(JSON.stringify(all.body)).not.toMatch(/email|password|hash/i);

    const page = await request(app).get('/users?limit=2&offset=1').set(h);
    expect(page.body.users.map((u) => u.username)).toEqual(['user2', 'user3']);

    const q = await request(app).get('/users?q=USER4').set(h);
    expect(q.body.users.map((u) => u.username)).toEqual(['user4']);

    expect((await request(app).get('/users?limit=0').set(h)).status).toBe(400);
  });
});

describe('saúde e roteamento', () => {
  test('/health e X-Served-By', async () => {
    const { app } = buildTestApp({ instanceId: 'replica-x' });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-served-by']).toBe('replica-x');
  });

  test('/health/ready devolve 503 quando o banco falha', async () => {
    const { createApp } = require('../../src/app');
    const { testConfig } = require('../helpers');
    const app = createApp({
      config: testConfig(),
      userRepository: new InMemoryUserRepository(),
      readinessCheck: async () => {
        throw new Error('db down');
      },
    });
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });

  test('404 para rota desconhecida', async () => {
    const { app } = buildTestApp();
    expect((await request(app).get('/nada')).status).toBe(404);
  });

  test('erro inesperado do repositório → 500 sem vazar detalhes', async () => {
    const repo = new InMemoryUserRepository();
    repo.findByLogin = async () => {
      throw new Error('segredo interno');
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = buildTestApp({ repo });
    const res = await request(app).post('/auth/login').send({ login: 'a', password: 'b' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('segredo interno');
    console.error.mockRestore();
  });
});

describe('preparação para réplicas (stateless)', () => {
  test('token emitido pela réplica 1 é aceito pela réplica 2 (mesmo banco e mesmo secret)', async () => {
    const shared = new InMemoryUserRepository();
    const r1 = buildTestApp({ repo: shared, instanceId: 'auth-1' }).app;
    const r2 = buildTestApp({ repo: shared, instanceId: 'auth-2' }).app;

    const u = validUser();
    const reg = await request(r1).post('/auth/register').send(u);
    expect(reg.headers['x-served-by']).toBe('auth-1');

    const login = await request(r2).post('/auth/login').send({ login: u.username, password: u.password });
    expect(login.headers['x-served-by']).toBe('auth-2');

    const me1 = await request(r1).get('/auth/me').set('Authorization', `Bearer ${login.body.token}`);
    expect(me1.status).toBe(200);
    expect(me1.body.user.username).toBe(u.username);
  });

  test('réplica com secret diferente rejeita o token', async () => {
    const shared = new InMemoryUserRepository();
    const r1 = buildTestApp({ repo: shared }).app;
    const r2 = buildTestApp({ repo: shared, env: { JWT_SECRET: 'outro-secret' } }).app;
    const { token } = await registerAndLogin(r1);
    expect((await request(r2).get('/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });
});
