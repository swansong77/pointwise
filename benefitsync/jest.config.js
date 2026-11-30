/** Unit tests: pure logic (safety, vault, connectors, normalization, recommendations) with no database. */
module.exports = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testMatch: ['<rootDir>/test/unit/**/*.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  collectCoverageFrom: ['src/engine/**/*.ts', 'src/connectors/**/*.ts', 'src/core/**/*.ts', '!src/connectors/connectors.provider.ts'],
  coverageDirectory: 'coverage/unit',
  coverageReporters: ['text-summary', 'json-summary'],
  coverageThreshold: { './src/engine/': { lines: 95, branches: 85, functions: 95, statements: 95 } },
};
