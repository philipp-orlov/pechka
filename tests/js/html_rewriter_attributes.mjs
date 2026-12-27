// The attributes of an element: a changed one keeps its name as it is written, and a change ends an iterator.
const run = (html, element) => console.log(new HTMLRewriter().on('p', { element }).transform(html));
run('<p Data-X=1 b=2>', (e) => { e.setAttribute('data-x', '"q"'); e.setAttribute('NEW', 'é'); });
run("<p A='1' a=2 C>", (e) => { e.setAttribute('a', 3); console.log(e.getAttribute('A'), e.getAttribute('C'), e.getAttribute('d'), e.hasAttribute('c')); });
run('<p A=1 a=2 b=3>', (e) => { e.removeAttribute('a'); e.removeAttribute('none'); console.log(JSON.stringify([...e.attributes])); });
run('<p a=1 b=2 c=3>', (e) => {
    const it = e.attributes, all = e.attributes;
    console.log(JSON.stringify(it.next()));
    e.setAttribute('b', 'new');
    console.log(it.next().done, JSON.stringify([...all]), JSON.stringify([...e.attributes]));
    const same = e.attributes;
    e.removeAttribute('none');
    console.log(JSON.stringify([...same]));
});
let kept;
run('<p a=1>', (e) => { kept = e; });
console.log(kept.attributes, kept.getAttribute('a'), kept.tagName);
