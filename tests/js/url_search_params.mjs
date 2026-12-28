// URLSearchParams: its pairs in one list, read and written by natives; what each member answers is Bun's.
const attempt = (f) => { try { return f(); } catch (e) { return `${e.name}: ${e.message} ${e.code}`; } };
const json = (x) => JSON.stringify(x);

console.log(json([...new URLSearchParams('?a=%zz&b=%e4%bd&c=%F0%9F%98%80&=x&&d&+e+=+f+&g=a=b&\ud800=ü&%EF%BB%BFx=1&h=%2B%2&%4')]));
console.log(String(new URLSearchParams([['~!\'()*-._ é😀\ud800\u4e00', '&=+%\0az09']])), String(new URLSearchParams([['x'.repeat(300), 'é '.repeat(2)]])).length);
console.log(attempt(() => String(new URLSearchParams(null))), String(new URLSearchParams(undefined)), String(new URLSearchParams(5)), String(new URLSearchParams(new Map([['a', 1], ['b', 2]]))),
    String(new URLSearchParams({ a: [1, 2], b: undefined, c: null })), String(new URLSearchParams(new URLSearchParams('a=1&a=2'))));

// A change is seen by a walk that has begun.
const params = new URLSearchParams('a=1&b=2&c=3&d=4');
const seen = [];
for (const [name] of params) {
    seen.push(name);
    if (name === 'a') params.delete('b');
}
params.forEach((value, name) => { seen.push(name + value); if (name === 'c') params.append('z', '9'); });
const walk = params.keys();
console.log(seen.join(), Object.prototype.toString.call(walk), walk[Symbol.iterator]() === walk, [...walk.map((k) => k + k)].join(), json([...params.values()]), json(walk.next()));
console.log(params[Symbol.iterator] === params.entries, Object.keys(params).length, Object.getOwnPropertyNames(params).length, URLSearchParams.length, params.size, params.length);

const p = new URLSearchParams('a=1&b=2&a=3&c=4&a=5');
console.log(p.get('a'), p.get('q'), json(p.getAll('a')), p.has('a'), p.has('a', '3'), p.has('a', 4), p.has('a', undefined), json(p));
p.set('a', 6);
p.set('n', 'x y');
p.delete('b', 'no');
console.log(String(p));
p.delete('b', 2);
p.append('a', '0');
p.sort();
console.log(String(p), p, new URLSearchParams());
const mixed = new URLSearchParams('b=1&a=2&\ufffd=3&\u{1f600}=4&a=1');
mixed.sort();
console.log(String(mixed));
for (const f of [() => p.get(), () => p.append('a'), () => p.has(), () => p.delete(), () => p.set('q'), () => p.getAll(), () => p.forEach()]) console.log(attempt(f));
console.log(attempt(() => URLSearchParams.prototype.get.call({}, 'a')).split(':')[0], attempt(() => new URLSearchParams([['a']])).split(':')[0]);

// Of a URL: each change goes to the other.
const url = new URL('http://x/?a=1&b=2');
url.searchParams.delete('a');
console.log(url.href);
url.search = '?z=%20';
console.log(json(url.searchParams.get('z')), String(url.searchParams), url.href);
url.searchParams.append('q', '1 2');
console.log(url.href, url.search);
url.href = 'http://y/?k=v';
console.log(url.searchParams.get('k'), url.searchParams.has('q'));
url.searchParams.delete('k');
console.log(url.href);
console.log(url);
