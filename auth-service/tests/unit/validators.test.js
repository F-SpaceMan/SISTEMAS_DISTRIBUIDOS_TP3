const { registerSchema, loginSchema, idParamSchema, listQuerySchema } = require('../../src/validators/schemas');

const base = { username: 'maria', email: 'Maria@Example.com', password: 'senha1234' };
const fails = (schema, data) => !schema.safeParse(data).success;

describe('registerSchema', () => {
  test('aceita dados válidos e normaliza e-mail', () => {
    const r = registerSchema.parse({ ...base, username: '  maria ' });
    expect(r.email).toBe('maria@example.com');
    expect(r.username).toBe('maria');
  });

  test.each(['username', 'email', 'password'])('campo ausente: %s', (field) => {
    const data = { ...base };
    delete data[field];
    expect(fails(registerSchema, data)).toBe(true);
  });

  test.each([
    ['curto', 'a1b2c3d'],
    ['sem número', 'somenteletras'],
    ['sem letra', '12345678'],
    ['maior que 72 bytes', 'a1'.repeat(40)],
  ])('senha inválida (%s)', (_n, password) => {
    expect(fails(registerSchema, { ...base, password })).toBe(true);
  });

  test.each(['ab', 'a'.repeat(31), 'com espaço', 'com@arroba', 'açúcar'])('username inválido: %s', (username) => {
    expect(fails(registerSchema, { ...base, username })).toBe(true);
  });

  test.each(['semarroba', 'a@', '@b.com'])('email inválido: %s', (email) => {
    expect(fails(registerSchema, { ...base, email })).toBe(true);
  });
});

describe('loginSchema / idParam / listQuery', () => {
  test('login exige login e password', () => {
    expect(fails(loginSchema, { login: 'x' })).toBe(true);
    expect(fails(loginSchema, { password: 'x' })).toBe(true);
    expect(fails(loginSchema, { login: '', password: 'x' })).toBe(true);
    expect(fails(loginSchema, { login: 'x', password: 'y' })).toBe(false);
  });

  test('id deve ser UUID', () => {
    expect(fails(idParamSchema, { id: '123' })).toBe(true);
    expect(fails(idParamSchema, { id: '11111111-1111-4111-8111-111111111111' })).toBe(false);
  });

  test('listQuery aplica defaults e limites', () => {
    expect(listQuerySchema.parse({})).toMatchObject({ limit: 20, offset: 0 });
    expect(listQuerySchema.parse({ limit: '5', offset: '10' })).toMatchObject({ limit: 5, offset: 10 });
    expect(fails(listQuerySchema, { limit: '1000' })).toBe(true);
    expect(fails(listQuerySchema, { offset: '-1' })).toBe(true);
  });
});
