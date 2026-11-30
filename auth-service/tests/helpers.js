const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { InMemoryUserRepository } = require('../src/repositories/inMemoryUserRepository');

const testConfig = (overrides = {}) =>
  loadConfig({ NODE_ENV: 'test', JWT_SECRET: 'test-secret', BCRYPT_ROUNDS: '4', ...overrides });

function buildTestApp({ repo = new InMemoryUserRepository(), instanceId = 'test', env } = {}) {
  const app = createApp({ config: testConfig(env), userRepository: repo, instanceId });
  return { app, repo };
}

const validUser = (n = 1) => ({
  username: `user${n}`,
  email: `user${n}@example.com`,
  password: 'senha1234',
});

module.exports = { testConfig, buildTestApp, validUser };
