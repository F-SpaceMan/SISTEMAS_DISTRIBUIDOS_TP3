const os = require('os');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const { createPasswordService } = require('./services/passwordService');
const { createTokenService } = require('./services/tokenService');
const { createAuthService } = require('./services/authService');
const { createUserService } = require('./services/userService');
const { createAuthController } = require('./controllers/authController');
const { createUserController } = require('./controllers/userController');
const { createAuthenticate } = require('./middlewares/authenticate');
const { notFoundHandler, errorHandler } = require('./middlewares/errorHandler');
const { buildRoutes } = require('./routes');

function createApp({ config, userRepository, avatarStorage, userLifecycle = null, readinessCheck = async () => true, instanceId = os.hostname() }) {
  const passwordService = createPasswordService({ rounds: config.bcryptRounds });
  const tokenService = createTokenService(config.jwt);
  const authService = createAuthService({ userRepository, passwordService, tokenService });
  const userService = createUserService({ userRepository, passwordService, tokenService, avatarStorage, userLifecycle });

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['X-Served-By'] }));
  app.use((req, res, next) => {
    if (req.method === 'PUT' && req.path === '/users/me/avatar') return next();
    return express.json({ limit: '32kb' })(req, res, next);
  });
  if (config.env !== 'test') app.use(morgan(`[${instanceId}] :method :url :status :response-time ms`));

  app.use((_req, res, next) => {
    res.setHeader('X-Served-By', instanceId);
    next();
  });

  app.get('/health', (_req, res) => res.json({ status: 'ok', instance: instanceId }));
  app.get('/health/ready', async (_req, res) => {
    try { await readinessCheck(); res.json({ status: 'ready', instance: instanceId }); }
    catch { res.status(503).json({ status: 'unavailable', instance: instanceId }); }
  });

  app.use(buildRoutes({
    authController: createAuthController({ authService, userService }),
    userController: createUserController({ userService }),
    authenticate: createAuthenticate(tokenService, { isUserDeleted: userLifecycle?.isDeleted }),
  }));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
