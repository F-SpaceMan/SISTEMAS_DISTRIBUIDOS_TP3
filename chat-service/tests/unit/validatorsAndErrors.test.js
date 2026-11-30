const {
  sendMessageSchema, createGroupSchema, addMembersSchema, historyQuerySchema, idParamSchema, memberParamSchema, userStatusParamSchema, directConversationSchema,
} = require('../../src/validators/schemas');
const { validate } = require('../../src/middlewares/validate');
const { errorHandler, notFoundHandler } = require('../../src/middlewares/errorHandler');
const { AppError, forbidden, notFound, unauthorized, validationError } = require('../../src/utils/errors');
const { loadConfig } = require('../../src/config');

const U1 = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const U2 = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };

describe('directConversationSchema', () => {
  test('aceita um destinatário válido', () => {
    expect(directConversationSchema.safeParse({ recipient: U2 }).success).toBe(true);
  });

  test('rejeita destinatário sem UUID/username válido', () => {
    expect(directConversationSchema.safeParse({ recipient: { id: 'x', username: '' } }).success).toBe(false);
  });
});

describe('sendMessageSchema', () => {
  test('aceita conversationId, recipient ou recipients', () => {
    expect(sendMessageSchema.safeParse({ conversationId: U1.id, content: 'oi' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ recipient: U2, content: 'oi' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ recipients: [U1, U2], content: 'oi' }).success).toBe(true);
  });
  test('exige ao menos um destino', () => {
    expect(sendMessageSchema.safeParse({ content: 'oi' }).success).toBe(false);
  });
  test('conteúdo: faz trim, rejeita vazio/só espaços e > 4000 caracteres', () => {
    expect(sendMessageSchema.parse({ recipient: U2, content: '  oi  ' }).content).toBe('oi');
    expect(sendMessageSchema.safeParse({ recipient: U2, content: '   ' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ recipient: U2, content: 'x'.repeat(4001) }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ recipient: U2, content: 'x'.repeat(4000) }).success).toBe(true);
  });
  test('ids precisam ser UUID; recipients limitado a 50', () => {
    expect(sendMessageSchema.safeParse({ recipient: { id: 'abc', username: 'x' }, content: 'oi' }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, username: `u${i}` }));
    expect(sendMessageSchema.safeParse({ recipients: many, content: 'oi' }).success).toBe(false);
  });
});

describe('demais schemas', () => {
  test('createGroup: nome 2–80 caracteres, members opcional', () => {
    expect(createGroupSchema.parse({ name: 'SD' }).members).toEqual([]);
    expect(createGroupSchema.safeParse({ name: 'a' }).success).toBe(false);
    expect(createGroupSchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
  });
  test('addMembers exige ao menos um', () => {
    expect(addMembersSchema.safeParse({ members: [] }).success).toBe(false);
    expect(addMembersSchema.safeParse({ members: [U2] }).success).toBe(true);
  });
  test('histórico: limit padrão 50, coerção numérica, máx 100, before ISO', () => {
    expect(historyQuerySchema.parse({}).limit).toBe(50);
    expect(historyQuerySchema.parse({ limit: '20' }).limit).toBe(20);
    expect(historyQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(historyQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(historyQuerySchema.safeParse({ before: 'ontem' }).success).toBe(false);
    expect(historyQuerySchema.safeParse({ before: '2026-01-01T10:00:00.000Z' }).success).toBe(true);
  });
  test('status de usuário exige UUID', () => {
    expect(userStatusParamSchema.safeParse({ userId: U2.id }).success).toBe(true);
    expect(userStatusParamSchema.safeParse({ userId: 'x' }).success).toBe(false);
  });
  test('params exigem UUID', () => {
    expect(idParamSchema.safeParse({ id: 'x' }).success).toBe(false);
    expect(memberParamSchema.safeParse({ id: U1.id, userId: U2.id }).success).toBe(true);
    expect(memberParamSchema.safeParse({ id: U1.id, userId: 'x' }).success).toBe(false);
  });
});

describe('middleware validate', () => {
  test('substitui req[source] pelos dados já normalizados', () => {
    const req = { body: { name: '  Grupo  ' } };
    const next = jest.fn();
    validate(createGroupSchema)(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.body).toEqual({ name: 'Grupo', members: [] });
  });
  test('erro → VALIDATION_ERROR 400 com details por campo', () => {
    const next = jest.fn();
    validate(createGroupSchema)({ body: { name: 'a' } }, {}, next);
    const err = next.mock.calls[0][0];
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(err.details[0].field).toBe('name');
  });
  test('body ausente é tratado como objeto vazio', () => {
    const next = jest.fn();
    validate(createGroupSchema)({}, {}, next);
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('errorHandler / notFoundHandler', () => {
  const makeRes = () => {
    const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
    return res;
  };
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  test('AppError mantém status, code, message e details', () => {
    const res = makeRes();
    errorHandler(validationError([{ field: 'a', message: 'b' }]), {}, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: { code: 'VALIDATION_ERROR', message: 'Dados inválidos', details: [{ field: 'a', message: 'b' }] } });
  });
  test.each([[forbidden(), 403], [notFound(), 404], [unauthorized('X', 'm'), 401]])('AppError %#', (err, status) => {
    const res = makeRes();
    errorHandler(err, {}, res);
    expect(res.status).toHaveBeenCalledWith(status);
  });
  test('JSON malformado do body-parser → 400 INVALID_JSON (antes virava 500)', () => {
    const res = makeRes();
    errorHandler(Object.assign(new SyntaxError('Unexpected token'), { type: 'entity.parse.failed', status: 400 }), {}, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error.code).toBe('INVALID_JSON');
  });
  test('corpo grande → 413', () => {
    const res = makeRes();
    errorHandler(Object.assign(new Error('too large'), { type: 'entity.too.large' }), {}, res);
    expect(res.status).toHaveBeenCalledWith(413);
  });
  test('erro desconhecido → 500 genérico, sem vazar a mensagem interna', () => {
    const res = makeRes();
    errorHandler(new Error('senha do banco: 1234'), {}, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('senha do banco');
  });
  test('notFoundHandler → 404 com método e caminho', () => {
    const res = makeRes();
    notFoundHandler({ method: 'GET', path: '/x' }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0].error.message).toContain('GET /x');
  });
  test('AppError carrega campos', () => {
    const e = new AppError(418, 'TEAPOT', 'bule', { a: 1 });
    expect(e).toMatchObject({ status: 418, code: 'TEAPOT', details: { a: 1 }, name: 'AppError' });
  });
});

describe('loadConfig', () => {
  test('padrões de desenvolvimento', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ env: 'development', port: 3000, runMigrations: true, jwt: { issuer: 'auth-service' } });
    expect(c.databaseUrl).toContain('/chat');
  });
  test('produção exige JWT_SECRET e recusa o segredo de desenvolvimento', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'dev-only-secret-change-me' })).toThrow(/desenvolvimento/);
    expect(loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'real' }).jwt.secret).toBe('real');
  });
  test('lê variáveis de ambiente', () => {
    const c = loadConfig({ PORT: '4000', REDIS_URL: 'redis://r:1', RUN_MIGRATIONS: 'false', JWT_ISSUER: 'x' });
    expect(c).toMatchObject({ port: 4000, redisUrl: 'redis://r:1', runMigrations: false });
    expect(c.jwt.issuer).toBe('x');
  });
});
