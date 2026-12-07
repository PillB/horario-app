/**
 * Jest config for mutation testing (CHG-115, `npm run test:mutation`).
 * Only the pure modules Stryker mutates, and their direct tests, in a Node environment that
 * reports per-test coverage to Stryker. The app's own config (package.json "jest") is unchanged.
 */
const base = require('./package.json').jest;

module.exports = {
  ...base,
  testEnvironment: '@stryker-mutator/jest-runner/jest-env/node',
  testMatch: [
    '<rootDir>/services/forecasting/__tests__/*.test.ts',
    '<rootDir>/utils/__tests__/autoAssignProof.test.ts',
    '<rootDir>/app/(tabs)/__tests__/schedulerMetrics.test.ts',
  ],
};
