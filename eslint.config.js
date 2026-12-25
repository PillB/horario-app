// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const globals = require('globals');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', '.claude/**', 'playwright-report/**', 'test-results/**', '.wrangler/**'],
  },
  {
    // eslint-config-expo 58 turns on eslint-plugin-react-hooks 7's React Compiler rules as errors.
    // The app does not use the React Compiler, and these rules flag about 70 effects and refs that
    // were written to the SDK 53 rules (loads started in an effect, request-id refs read in render).
    // Off until a separate change adopts the compiler and rewrites them (CHG-154); rules-of-hooks
    // and exhaustive-deps stay on as before.
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/globals': 'off',
    },
  },
  {
    // CommonJS scripts run by Node.
    files: ['scripts/**/*.js'],
    languageOptions: { globals: globals.node },
  },
]);
