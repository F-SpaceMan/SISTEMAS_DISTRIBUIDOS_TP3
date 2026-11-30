const jwt = require('jsonwebtoken');
const { unauthorized } = require('../utils/errors');

// Contrato do token (HS256): sub = id do usuário, username, iss, iat, exp.
// O chat-service valida localmente com o mesmo JWT_SECRET: nenhuma chamada de rede necessária.
function createTokenService({ secret, issuer, expiresInSeconds }) {
  if (!secret) throw new Error('secret é obrigatório');

  return {
    expiresInSeconds,

    sign(user) {
      return jwt.sign({ username: user.username }, secret, {
        algorithm: 'HS256',
        subject: user.id,
        issuer,
        expiresIn: expiresInSeconds,
      });
    },

    verify(token) {
      let p;
      try {
        p = jwt.verify(token, secret, { algorithms: ['HS256'], issuer });
      } catch (err) {
        if (err.name === 'TokenExpiredError') {
          throw unauthorized('TOKEN_EXPIRED', 'Token expirado');
        }
        throw unauthorized('INVALID_TOKEN', 'Token inválido');
      }
      if (!p.sub) throw unauthorized('INVALID_TOKEN', 'Token inválido');
      return { id: p.sub, username: p.username, issuedAt: p.iat, expiresAt: p.exp };
    },
  };
}

module.exports = { createTokenService };
