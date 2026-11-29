// Bun.s3, S3Client and S3File against an S3 store (tests/services/run.sh starts MinIO): writes, reads, ranges, stat,
// list, presigned URLs, multipart writers and errors, as Bun gives them.
import { S3Client } from 'bun';

const show = (label, v) => console.log(label.padEnd(14), Bun.inspect(v).replace(/\s+/g, ' '));
const env = process.env;
const s3 = new S3Client({ accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY, bucket: env.S3_BUCKET,
    endpoint: env.S3_ENDPOINT });

const f = s3.file('dir/hello.txt');
show('name', [f.name, f.bucket, f instanceof Blob]);
show('write', await f.write('hello world'));
show('text', await f.text());
show('exists', await f.exists());
show('size', await f.size);
show('bytes', await f.bytes());
show('arrayBuffer', (await f.arrayBuffer()).byteLength);
show('slice', await f.slice(6, 11).text());
show('slice open', await f.slice(6).text());
const st = await f.stat();
show('stat', [st.size, typeof st.etag, st.lastModified instanceof Date, st.type]);
show('json write', await s3.write('data.json', JSON.stringify({ a: 1 }), { type: 'application/json' }));
show('json', await s3.file('data.json').json());
show('json type', (await s3.file('data.json').stat()).type);
show('buffer write', await s3.file('bin').write(new Uint8Array([1, 2, 3])));
show('buffer read', await s3.file('bin').bytes());
show('static exists', await s3.exists('bin'));
show('static size', await s3.size('bin'));
const listed = await s3.list({ prefix: 'dir/' });
show('list', [listed.contents.map((o) => [o.key, o.size, typeof o.eTag, typeof o.lastModified]), listed.isTruncated, listed.keyCount]);
const all = await s3.list();
show('list all', all.contents.map((o) => o.key).sort());

const url = f.presign({ expiresIn: 60 });
const u = new URL(url);
show('presign', [u.origin, u.pathname, u.searchParams.get('X-Amz-Algorithm'), u.searchParams.get('X-Amz-Expires'),
    u.searchParams.has('X-Amz-Signature'), u.searchParams.get('X-Amz-SignedHeaders')]);
show('presigned get', await (await fetch(url)).text());
const put = s3.presign('put.txt', { method: 'PUT', expiresIn: 60 });
show('presigned put', (await fetch(put, { method: 'PUT', body: 'via presign' })).status);
show('after put', await s3.file('put.txt').text());

const w = s3.file('big.bin').writer({ partSize: 5 * 1024 * 1024 });
const chunk = new Uint8Array(1024 * 1024).fill(97);
for (let i = 0; i < 12; i++) w.write(chunk);
show('writer end', await w.end());
show('big size', await s3.file('big.bin').size);
show('big slice', await s3.file('big.bin').slice(12 * 1024 * 1024 - 3).text());

show('delete', await f.delete());
show('exists after', await f.exists());
try { await f.text(); } catch (e) { show('missing', [e.name, e.code, e.message]); }
try { await s3.file('x', { bucket: 'no-such-bucket' }).text(); } catch (e) { show('no bucket', [e.name, e.code]); }
const bad = new S3Client({ accessKeyId: 'nobody', secretAccessKey: 'wrong', bucket: env.S3_BUCKET, endpoint: env.S3_ENDPOINT });
try { await bad.file('bin').text(); } catch (e) { show('bad key', [e.name, e.code]); }
for (const k of ['bin', 'data.json', 'put.txt', 'big.bin']) await s3.unlink(k);
show('cleaned', (await s3.list()).contents);
show('default', typeof Bun.s3, typeof Bun.s3.file);
