/**
 * jsdom for tests that render React Native components through react-native-web (CHG-163).
 *
 * The react-native Jest preset's setup file (since Expo SDK 58) defines `window` on the
 * global object. Under jsdom `window` is the global itself and cannot be redefined, so the
 * suite failed to start. This environment lets every other property of that call through and
 * skips only `window`, which jsdom already provides. Used by components/__tests__/webA11y.test.tsx.
 */
const { TestEnvironment } = require('jest-environment-jsdom');

class RnWebJsdomEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    const global = this.global;
    const defineProperties = global.Object.defineProperties;
    global.Object.defineProperties = function defineWithoutWindow(target, props) {
      if (target === global && props && Object.prototype.hasOwnProperty.call(props, 'window')) {
        const { window: _skipped, ...rest } = props;
        return defineProperties.call(this, target, rest);
      }
      return defineProperties.call(this, target, props);
    };
  }
}

module.exports = RnWebJsdomEnvironment;
