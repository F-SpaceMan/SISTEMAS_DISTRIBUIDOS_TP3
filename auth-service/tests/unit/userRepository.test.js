const { PgUserRepository } = require('../../src/repositories/userRepository');
const { InMemoryUserRepository } = require('../../src/repositories/inMemoryUserRepository');

const row = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'ana',
  email: 'ana@example.com',
  password_hash: '$2a$04$hash',
  created_at: new Date('2026-01-01T00:00:00Z'),
};

describe('PgUserRepository (pool simulado)', () => {
  test('create mapeia colunas snake_case → camelCase e usa parâmetros', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [row] }) };
    const user = await new PgUserRepository(pool).create({ username: 'ana', email: 'ana@example.com', passwordHash: 'h' });
    expect(user).toMatchObject({ id: row.id, username: 'ana', email: row.email, passwordHash: row.password_hash, createdAt: row.created_at });
    expect(pool.query.mock.calls[0][0]).toMatch(/INSERT INTO users/);
    expect(pool.query.mock.calls[0][1]).toEqual(['ana', 'ana@example.com', 'h']);
  });

  test('violação de unicidade do username → USERNAME_TAKEN', async () => {
    const pool = { query: jest.fn().mockRejectedValue({ code: '23505', constraint: 'users_username_lower_uidx' }) };
    await expect(new PgUserRepository(pool).create({})).rejects.toMatchObject({ status: 409, code: 'USERNAME_TAKEN' });
  });

  test('violação de unicidade do e-mail → EMAIL_TAKEN', async () => {
    const pool = { query: jest.fn().mockRejectedValue({ code: '23505', constraint: 'users_email_lower_uidx' }) };
    await expect(new PgUserRepository(pool).create({})).rejects.toMatchObject({ status: 409, code: 'EMAIL_TAKEN' });
  });

  test('outros erros do banco são propagados', async () => {
    const boom = new Error('conexão perdida');
    const pool = { query: jest.fn().mockRejectedValue(boom) };
    await expect(new PgUserRepository(pool).create({})).rejects.toBe(boom);
  });

  test('findById retorna null quando não existe', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    expect(await new PgUserRepository(pool).findById(row.id)).toBeNull();
  });

  test('list escapa curingas do LIKE e retorna total', async () => {
    const pool = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce({ rows: [{ total: 7 }] }),
    };
    const res = await new PgUserRepository(pool).list({ limit: 10, offset: 0, q: 'A_%' });
    expect(res.total).toBe(7);
    expect(res.items).toHaveLength(1);
    expect(pool.query.mock.calls[0][1][0]).toBe('a\\_\\%%');
  });
});

describe('InMemoryUserRepository (mesmo contrato)', () => {
  test('unicidade, busca, paginação e ordenação', async () => {
    const repo = new InMemoryUserRepository();
    for (const n of ['carlos', 'ana', 'amanda']) {
      await repo.create({ username: n, email: `${n}@x.com`, passwordHash: 'h' });
    }
    await expect(repo.create({ username: 'ANA', email: 'novo@x.com', passwordHash: 'h' })).rejects.toMatchObject({ code: 'USERNAME_TAKEN' });
    await expect(repo.create({ username: 'novo', email: 'ANA@x.com', passwordHash: 'h' })).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });

    const all = await repo.list({ limit: 10, offset: 0 });
    expect(all.items.map((u) => u.username)).toEqual(['amanda', 'ana', 'carlos']);
    expect((await repo.list({ limit: 10, offset: 0, q: 'AN' })).total).toBe(1);
    expect((await repo.list({ limit: 1, offset: 1 })).items[0].username).toBe('ana');
    expect(await repo.findByLogin('CARLOS@x.com')).toMatchObject({ username: 'carlos' });
    expect(await repo.findById('nao-existe')).toBeNull();
  });
});
