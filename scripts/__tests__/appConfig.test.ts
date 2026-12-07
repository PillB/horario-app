/**
 * app.config.js (CHG-112) must leave the web deploy exactly as app.json says
 * (server output, API routes) and switch only the artifact build to a
 * single-page export.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const appJson = require('../../app.json') as { expo: Record<string, unknown> & { web: Record<string, unknown> } };
const dynamicConfig = require('../../app.config.js') as (ctx: { config: Record<string, unknown> }) => Record<string, unknown>;

afterEach(() => {
  delete process.env.HORARIO_BUILD_TARGET;
});

it('returns app.json unchanged for the web deploy and native builds', () => {
  expect(dynamicConfig({ config: appJson.expo })).toBe(appJson.expo);
  expect(appJson.expo.web.output).toBe('server');
});

it('switches only web.output to "single" for the artifact build', () => {
  process.env.HORARIO_BUILD_TARGET = 'artifact';
  const config = dynamicConfig({ config: appJson.expo }) as typeof appJson.expo;
  expect(config.web).toEqual({ ...appJson.expo.web, output: 'single' });
  expect({ ...config, web: appJson.expo.web }).toEqual(appJson.expo);
  // app.json itself is not modified.
  expect(appJson.expo.web.output).toBe('server');
});
