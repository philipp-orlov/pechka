console.log({ a: 1, b: 'two', c: [1, 2, 3], d: { e: { f: { g: 1 } } } });
console.log([{ a: 1, b: 2 }, { a: 3, b: 4 }], [[1, [2, [3, [4]]]]]);
console.log({ root: '/', dir: '/home/u', base: 'f.tar.gz', ext: '.gz', name: 'f.tar' });
console.log(new Set(['a', 'b']), new Map([['k', { v: 1 }]]), [undefined, null, -0, 1n, Symbol('s')]);
class Foo { constructor() { this.x = 1; } }
console.log(new Foo(), [function named() {}, () => {}, class K {}], /re/g, new Date(0));
const circ = { name: 'c' }; circ.self = circ; console.log(circ);
console.log([1, , 3], new Array(5), { 'needs quote': 1, valid_id: 2 }, Object.create(null));
console.log(new Error('boom').message, new Uint8Array([1, 2]), Promise.resolve(4), new Promise(() => {}));
console.log('%s is %d years and %i, %j %o', 'Bob', 42.5, 42.5, { a: 1 }, [1]);
console.log(Array.from({ length: 30 }, (_, i) => 'item' + i).slice(0, 8));
console.log({ longPropertyName1: 'some long value here', longPropertyName2: 'another long value', n: 3 });

// An error in Bun.inspect: the message line has the error's own name; its own properties follow, not the name, code
// last (also one that cannot be listed), the names to one width.
{
    const head = (e) => Bun.inspect(e).split('\n').filter((l) => !/^\s+at /.test(l) && !/^\s*\d+ \|/.test(l) && !/^\s+\^/.test(l)).join('|');
    const plain = new Error('m');
    plain.code = 'C';
    plain.longerKey = 1;
    console.log(head(plain));
    class Named extends Error {
        constructor(m) {
            super(m);
            Object.defineProperty(this, 'name', { value: 'NamedError', writable: true, enumerable: true, configurable: true });
            this.code = 'X';
            this.errno = '1';
            this.severity = 'ERROR';
        }
    }
    console.log(head(new Named('nm')));
    const renamed = new Error('renamed');
    renamed.name = 'Foo';
    console.log(head(renamed));
    console.log(head(Object.defineProperty(new TypeError('hidden code'), 'code', { value: 'E', writable: true, configurable: true })));
}
