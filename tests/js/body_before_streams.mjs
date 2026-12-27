// Bodies before the program has asked for a stream, then of streams: web/streams is loaded by the first that needs it.
const said = [];
const plain = new Response({ toString() { return 'an object'; } });
said.push(await plain.text());
said.push(await new Response(new URLSearchParams({ a: '1' })).text());
const twice = new Response('twice');
const copy = twice.clone();
said.push(await twice.text() + (await copy.text()) + twice.bodyUsed);
const parts = { async *[Symbol.asyncIterator]() { yield 'a'; yield 'b'; } };
said.push(await new Response(parts).text());
const body = new Response('of a string').body;
said.push(body instanceof ReadableStream, new TextDecoder().decode((await body.getReader().read()).value));
const stream = new ReadableStream({ start(c) { c.enqueue('of '); c.enqueue('a stream'); c.close(); } });
const both = new Response(stream);
const other = both.clone();
said.push(await both.text(), await other.text(), stream.locked);
try { new Response(stream); } catch (e) { said.push(e.name); }
const server = Bun.serve({
    port: 0,
    async fetch(request) {
        if (request.method === 'POST') return new Response(request.body);
        request.signal.addEventListener('abort', () => {});
        return new Response(parts);
    },
});
said.push(await (await fetch(server.url)).text());
said.push(await (await fetch(server.url, { method: 'POST', body: 'sent back' })).text());
server.stop(true);
console.log(said.join('\n'));
