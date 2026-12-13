// Serve the built pages with their real Worker headers. Use synthetic staff
// credentials and no database or payment settings. Specs mock their own APIs.
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import worker from '../dist/server/index.js';

const port = Number(process.argv[2]);
const origin = 'http://127.0.0.1:' + port;
const env = { timingSafeEqual, ADMIN_USERNAME: 'staff', ADMIN_PASSWORD: 'test-only' };
createServer(async (req, res) => {
  const headers = new Headers({ authorization: 'Basic ' + btoa('staff:test-only') });
  const request = new Request(origin + req.url, { method: req.method, headers });
  const response = await worker.fetch(request, env, { waitUntil() {} });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, '127.0.0.1');
