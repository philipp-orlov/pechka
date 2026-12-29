import { s3 } from "bun"; // reads S3_ENDPOINT, S3_BUCKET and the keys

const report = s3.file("reports/2026-12.json");
await report.write(JSON.stringify({ total: 42 }));

const data = await report.json();
const first = await report.slice(0, 1024).text(); // a range request
const { size, etag } = await report.stat();

// A link that a browser can open for the next hour.
const url = report.presign({ expiresIn: 3600 });
