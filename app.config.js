// Dynamic Expo config: app.json stays the source of truth (Expo passes it in
// as `config`). Only the artifact build target changes anything.
module.exports = ({ config }) => {
  if (process.env.HORARIO_BUILD_TARGET !== 'artifact') return config;
  return { ...config, web: { ...config.web, output: 'single' } };
};
