// A tiny JSX runtime for tests/js/jsx_render.jsx: elements to HTML text.
export const Fragment = Symbol('Fragment');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function render(node) {
    if (node == null || node === false) return '';
    if (Array.isArray(node)) return node.map(render).join('');
    if (typeof node !== 'object') return esc(node);
    const { type, props } = node;
    if (type === Fragment) return render(props.children);
    if (typeof type === 'function') return render(type(props));
    const attrs = Object.entries(props).filter(([k]) => k !== 'children').map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join('');
    return `<${type}${attrs}>${render(props.children)}</${type}>`;
}
export const jsx = (type, props, key) => ({ type, props, key, toString() { return render(this); } });
export const jsxs = jsx;
