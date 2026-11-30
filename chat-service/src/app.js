const os = require('os');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const { createChatService } = require('./services/chatService');
const { createChatController } = require('./controllers/chatController');
const { createAuthenticate } = require('./middlewares/authenticate');
const { notFoundHandler, errorHandler } = require('./middlewares/errorHandler');
const { buildRoutes } = require('./routes');
const { createInMemoryPresence } = require('./services/presenceService');

function createApp({ config, chatRepository, pubsub, presence = createInMemoryPresence(), isUserDeleted = null, readinessCheck = async () => true, instanceId = os.hostname() }) {
  const chatService = createChatService({ chatRepository, pubsub });
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['X-Served-By'] }));
  app.use(express.json({ limit: '32kb' }));
  if (config.env !== 'test') app.use(morgan(`[${instanceId}] :method :url :status :response-time ms`));

  app.use((_req, res, next) => {
    res.setHeader('X-Served-By', instanceId);
    next();
  });

  app.get('/health', (_req, res) => res.json({ status: 'ok', instance: instanceId }));
  app.get('/health/ready', async (_req, res) => {
    try {
      await readinessCheck();
      res.json({ status: 'ready', instance: instanceId });
    } catch {
      res.status(503).json({ status: 'unavailable', instance: instanceId });
    }
  });

  app.use(
    buildRoutes({
      chatController: createChatController({ chatService, presence }),
      authenticate: createAuthenticate(config.jwt, { isUserDeleted }),
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, chatService };
}

module.exports = { createApp };
