import { two, three } from './ring2.mjs';
export { two } from './ring2.mjs';
export const one = () => typeof three + (two ? two() : 'none');
export const early = (() => { try { return typeof two; } catch (e) { return e.name; } })();
