const jwt = require('jsonwebtoken');
const { unauthorized } = require('../utils/errors');

function verifyJwt(token, { secret, issuer }) {
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'], issuer });
    if (!p.sub) throw unauthorized('INVALID_TOKEN', 'Token sem subject');
    return { id: p.sub, username: p.username };
  } catch (err) {
    if (err.name === 'TokenExpiredError') throw unauthorized('TOKEN_EXPIRED', 'Token expirado');
    throw unauthorized('INVALID_TOKEN', 'Token inválido');
  }
}

function createAuthenticate(jwtConfig, { isUserDeleted } = {}) {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header) return next(unauthorized('MISSING_TOKEN', 'Token ausente'));
    const [scheme, token, ...rest] = header.split(' ');
    if (scheme !== 'Bearer' || !token || rest.length) return next(unauthorized('INVALID_TOKEN', 'Header Authorization inválido'));

    try {
      req.user = verifyJwt(token, jwtConfig);
      if (isUserDeleted && await isUserDeleted(req.user.id)) {
        return next(unauthorized('ACCOUNT_DELETED', 'Esta conta foi excluída'));
      }
      next();
    } catch (err) { next(err); }
  };
}

module.exports = { createAuthenticate, verifyJwt };
