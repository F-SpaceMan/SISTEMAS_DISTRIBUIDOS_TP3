const jwt = require('jsonwebtoken');
const { createTokenService } = require('../../src/services/tokenService');

const opts = { secret: 's3cret', issuer: 'auth-service', expiresInSeconds: 60 };
const user = { id: '11111111-1111-4111-8111-111111111111', username: 'ana' };

describe('tokenService', () => {
  const svc = createTokenService(opts);

  test('sign + verify devolve id e username', () => {
    const payload = svc.verify(svc.sign(user));
    expect(payload).toMatchObject({ id: user.id, username: 'ana' });
    expect(payload.expiresAt - payload.issuedAt).toBe(60);
  });

  test('exige secret', () => {
    expect(() => createTokenService({ ...opts, secret: '' })).toThrow();
  });

  test('rejeita token malformado', () => {
    expect(() => svc.verify('lixo')).toThrow(expect.objectContaining({ status: 401, code: 'INVALID_TOKEN' }));
  });

  test('rejeita token assinado com outro secret', () => {
    const forged = createTokenService({ ...opts, secret: 'outro' }).sign(user);
    expect(() => svc.verify(forged)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });

  test('rejeita token adulterado no payload', () => {
    const [h, , s] = svc.sign(user).split('.');
    const fakePayload = Buffer.from(JSON.stringify({ sub: 'outro', username: 'x' })).toString('base64url');
    expect(() => svc.verify(`${h}.${fakePayload}.${s}`)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });

  test('rejeita token expirado com código próprio', () => {
    const expired = jwt.sign({ username: 'ana' }, opts.secret, { subject: user.id, issuer: opts.issuer, expiresIn: -10 });
    expect(() => svc.verify(expired)).toThrow(expect.objectContaining({ code: 'TOKEN_EXPIRED' }));
  });

  test('rejeita issuer diferente', () => {
    const t = jwt.sign({ username: 'ana' }, opts.secret, { subject: user.id, issuer: 'outro' });
    expect(() => svc.verify(t)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });

  test('rejeita alg=none', () => {
    const t = jwt.sign({ username: 'ana' }, '', { algorithm: 'none', subject: user.id, issuer: opts.issuer });
    expect(() => svc.verify(t)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });

  test('rejeita token sem subject', () => {
    const t = jwt.sign({ username: 'ana' }, opts.secret, { issuer: opts.issuer });
    expect(() => svc.verify(t)).toThrow(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });
});
