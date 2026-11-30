const jwt = require('jsonwebtoken');
const { createAuthenticate, verifyJwt } = require('../../src/middlewares/authenticate');

const cfg = { secret: 'segredo-de-teste', issuer: 'auth-service' };
const ID = '11111111-1111-4111-8111-111111111111';
const sign = (opts = {}, payload = { username: 'alice' }, secret = cfg.secret) =>
  jwt.sign(payload, secret, { subject: ID, issuer: cfg.issuer, ...opts });

function run(header) {
  const req = { headers: header === undefined ? {} : { authorization: header } };
  const next = jest.fn();
  createAuthenticate(cfg)(req, {}, next);
  return { req, next, err: next.mock.calls[0]?.[0] };
}

describe('verifyJwt', () => {
  test('token válido → { id, username }', () => {
    expect(verifyJwt(sign(), cfg)).toEqual({ id: ID, username: 'alice' });
  });
  test('assinatura errada → INVALID_TOKEN', () => {
    expect(() => verifyJwt(sign({}, undefined, 'outro-segredo'), cfg)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN', status: 401 }));
  });
  test('expirado → TOKEN_EXPIRED', () => {
    expect(() => verifyJwt(sign({ expiresIn: -10 }), cfg)).toThrow(expect.objectContaining({ code: 'TOKEN_EXPIRED' }));
  });
  test('issuer diferente → INVALID_TOKEN', () => {
    expect(() => verifyJwt(sign({ issuer: 'impostor' }), cfg)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });
  test('sem subject → INVALID_TOKEN', () => {
    const t = jwt.sign({ username: 'x' }, cfg.secret, { issuer: cfg.issuer });
    expect(() => verifyJwt(t, cfg)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });
  test('algoritmo "none" é recusado (só HS256)', () => {
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: ID, iss: cfg.issuer })).toString('base64url')}.`;
    expect(() => verifyJwt(none, cfg)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });
  test('lixo → INVALID_TOKEN', () => {
    expect(() => verifyJwt('abc.def.ghi', cfg)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });
});

describe('middleware authenticate', () => {
  test('Bearer válido preenche req.user e chama next() sem erro', () => {
    const { req, next, err } = run(`Bearer ${sign()}`);
    expect(err).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual({ id: ID, username: 'alice' });
  });
  test('sem header → MISSING_TOKEN', () => expect(run(undefined).err).toMatchObject({ code: 'MISSING_TOKEN', status: 401 }));
  test.each(['Basic abc', 'Bearer', `Bearer ${'a'} ${'b'}`, 'bearer x'])('formato inválido "%s" → INVALID_TOKEN', (h) => {
    expect(run(h).err).toMatchObject({ code: 'INVALID_TOKEN' });
  });
  test('token expirado → TOKEN_EXPIRED', () => {
    expect(run(`Bearer ${sign({ expiresIn: -5 })}`).err).toMatchObject({ code: 'TOKEN_EXPIRED' });
  });
});
