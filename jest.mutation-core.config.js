/**
 * Jest config for the scheduled mutation run on the labor engine and the assigner (CHG-121,
 * `npm run test:mutation:core`). Same as jest.mutation.config.js, with every test that runs the engine or the assigner.
 */
const base = require('./package.json').jest;

module.exports = {
  ...base,
  testEnvironment: '@stryker-mutator/jest-runner/jest-env/node',
  testMatch: [
    '<rootDir>/services/labor/__tests__/engine.test.ts',
    '<rootDir>/services/labor/__tests__/golden.test.ts',
    '<rootDir>/services/labor/__tests__/overrides.test.ts',
    '<rootDir>/services/labor/__tests__/assignerConstraints.test.ts',
    '<rootDir>/services/labor/__tests__/researchAudit.test.ts',
    '<rootDir>/services/labor/__tests__/openItems.test.ts',
    '<rootDir>/services/labor/__tests__/weeklyRules.test.ts',
    '<rootDir>/services/labor/__tests__/ruleBoundaries.test.ts',
    '<rootDir>/hooks/__tests__/complianceDstGap.test.ts',
    '<rootDir>/services/__tests__/shiftAssigner*.test.ts',
  ],
};
