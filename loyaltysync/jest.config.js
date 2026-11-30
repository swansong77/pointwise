/** Unit tests: pure logic (safety, vault, connectors, normalization, recommendations) with no database. */
module.exports = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testMatch: ['<rootDir>/test/unit/**/*.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  collectCoverageFrom: ['src/**/*.ts', '!src/platform/**', '!src/main.ts'],
  coverageDirectory: 'coverage/unit',
  coverageReporters: ['text-summary', 'json-summary'],
  coverageThreshold: {},
};
