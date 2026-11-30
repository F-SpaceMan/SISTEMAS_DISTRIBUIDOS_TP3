require('dotenv').config({ quiet: true });

const DEV_SECRET = 'dev-only-secret-change-me';

function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const secret = env.JWT_SECRET || (nodeEnv === 'production' ? '' : DEV_SECRET);
  if (!secret) throw new Error('JWT_SECRET é obrigatório em produção');
  if (nodeEnv === 'production' && secret === DEV_SECRET) {
    throw new Error('JWT_SECRET não pode usar o valor de desenvolvimento em produção');
  }

  return {
    env: nodeEnv,
    port: parseInt(env.PORT || '3000', 10),
    databaseUrl: env.DATABASE_URL || 'postgres://chat:chat@localhost:5432/chat',
    redisUrl: env.REDIS_URL || 'redis://localhost:6379',
    runMigrations: (env.RUN_MIGRATIONS || 'true') === 'true',
    corsOrigin: env.CORS_ORIGIN || '*',
    jwt: {
      secret,
      issuer: env.JWT_ISSUER || 'auth-service',
    },
  };
}

module.exports = { loadConfig };
