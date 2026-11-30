const { unauthorized, usernameTaken, emailTaken } = require('../utils/errors');
const { toPrivateUser } = require('../models/user');

function createAuthService({ userRepository, passwordService, tokenService }) {
  // Hash descartável para equalizar o tempo de resposta quando o usuário não existe
  // (evita enumeração de usuários por timing).
  const dummyHashPromise = passwordService.hash('dummy-password-1');

  return {
    async register({ username, email, password }) {
      // Checagens prévias dão erro amigável e evitam hash desnecessário;
      // a restrição UNIQUE do banco continua sendo a garantia final contra corridas.
      if (await userRepository.findByUsername(username)) throw usernameTaken();
      if (await userRepository.findByEmail(email)) throw emailTaken();

      const passwordHash = await passwordService.hash(password);
      const user = await userRepository.create({ username, email, passwordHash });
      return toPrivateUser(user);
    },

    async login({ login, password }) {
      const user = await userRepository.findByLogin(login);
      const hash = user ? user.passwordHash : await dummyHashPromise;
      const ok = await passwordService.verify(password, hash);
      if (!user || !ok) throw unauthorized('INVALID_CREDENTIALS', 'Credenciais inválidas');

      return {
        token: tokenService.sign(user),
        tokenType: 'Bearer',
        expiresIn: tokenService.expiresInSeconds,
        user: toPrivateUser(user),
      };
    },

    validateToken(token) {
      return tokenService.verify(token);
    },
  };
}

module.exports = { createAuthService };
