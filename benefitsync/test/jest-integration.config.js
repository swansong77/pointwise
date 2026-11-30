/** Integration tests: real PostgreSQL (LS_DATABASE_URL, a database of its own) and the Nest app through supertest. */
module.exports = {
  rootDir: '..',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testTimeout: 30000,
  globalSetup: '<rootDir>/test/integration/global-setup.js',
  setupFiles: ['<rootDir>/test/integration/env.js'],
};
