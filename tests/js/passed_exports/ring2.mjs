export { one } from './ring1.mjs';
import * as first from './ring1.mjs';
export const two = () => 'two';
export const three = 3;
export const before = (() => { try { return String(first.one); } catch (e) { return e.name; } })();
