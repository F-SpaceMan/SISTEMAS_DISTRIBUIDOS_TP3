const { unauthorized } = require('../utils/errors');

function createAuthenticate(tokenService, { isUserDeleted } = {}) {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header) return next(unauthorized('MISSING_TOKEN', 'Token de autenticação ausente'));

    const [scheme, token, ...rest] = header.split(' ');
    if (scheme !== 'Bearer' || !token || rest.length) {
      return next(unauthorized('INVALID_TOKEN', 'Formato do header Authorization inválido'));
    }

    try {
      const payload = tokenService.verify(token);
      if (isUserDeleted && await isUserDeleted(payload.id)) {
        return next(unauthorized('ACCOUNT_DELETED', 'Esta conta foi excluída'));
      }
      req.user = { id: payload.id, username: payload.username };
      next();
    } catch (err) { next(err); }
  };
}

module.exports = { createAuthenticate };
