// The development form of tests/js/jsx_rt (what Bun and pechka call outside production).
import { jsx, Fragment } from './jsx-runtime.js';
export { Fragment };
export const jsxDEV = (type, props, key) => jsx(type, props, key);
