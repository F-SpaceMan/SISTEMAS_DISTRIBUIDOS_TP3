const { createAuthenticate } = require('../../src/middlewares/authenticate');
const { createTokenService } = require('../../src/services/tokenService');

const tokenService = createTokenService({ secret: 's', issuer: 'auth-service', expiresInSeconds: 60 });
const authenticate = createAuthenticate(tokenService);
const user = { id: '11111111-1111-4111-8111-111111111111', username: 'ana' };

const run = (authorization) => {
  const req = { headers: authorization === undefined ? {} : { authorization } };
  const next = jest.fn();
  authenticate(req, {}, next);
  return { req, next, err: next.mock.calls[0][0] };
};

describe('middleware authenticate', () => {
  test('token válido popula req.user e chama next sem erro', () => {
    const { req, err } = run(`Bearer ${tokenService.sign(user)}`);
    expect(err).toBeUndefined();
    expect(req.user).toEqual(user);
  });

  test('sem header → MISSING_TOKEN', () => {
    expect(run(undefined).err).toMatchObject({ status: 401, code: 'MISSING_TOKEN' });
  });

  test.each(['Basic abc', 'Bearer', 'Bearer a b', 'abc'])('formato inválido: %s', (h) => {
    expect(run(h).err).toMatchObject({ status: 401, code: 'INVALID_TOKEN' });
  });

  test('token inválido → 401 e req.user não definido', () => {
    const { req, err } = run('Bearer abc.def.ghi');
    expect(err).toMatchObject({ status: 401, code: 'INVALID_TOKEN' });
    expect(req.user).toBeUndefined();
  });
});
