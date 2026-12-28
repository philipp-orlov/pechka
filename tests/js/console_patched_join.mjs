// A program that changes `join` still gets the lines of its console as they are.
Array.prototype.join = () => 'join';
console.log('one');
console.log('one', 'two', 'three');
console.log('n', 5, true, null, undefined);
console.log({ a: 1, b: 'x' }, [1, 2]);
console.log('%s and %d', 'x', 5, 'rest');
