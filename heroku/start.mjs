// Starts in the host project's root. Only the public HTTP server binds to $PORT.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import next from 'next';
import pg from 'pg';
import { createHotel } from './hotel.mjs';

const port = Number(process.env.PORT);
const study = new URL(process.env.APP_ORIGIN);
const hotelOrigin = 'https://rexonresidency.company';
const hotelHost = new URL(hotelOrigin).hostname;
const hotelRevision = readFileSync(new URL('../REVISION', import.meta.url), 'utf8').trim();
if (port === 3000 || !Number.isInteger(port) || port < 1 || study.hostname === hotelHost) {
  throw new Error('Check the public port and host application origin.');
}

const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 15000,
  connectionTimeoutMillis: 8000, statement_timeout: 15000, application_name: 'rexon',
});
db.on('error', err => console.error('Hotel database connection error', err.code));
const site = next({ dev: false, hostname: '0.0.0.0', port });
const handleStudy = site.getRequestHandler();
const [handleHotel] = await Promise.all([createHotel(db, hotelOrigin), site.prepare()]);

const server = createServer(async (req, res) => {
  try {
    const host = (req.headers.host || '').toLowerCase().replace(/:(80|443)$/, '');
    const hotel = host === hotelHost || host === 'www.' + hotelHost;
    if (!hotel && host !== study.hostname) return res.writeHead(421).end();
    if (!req.url.startsWith('/') || req.url.includes('\\') || req.url.startsWith('//')) {
      return res.writeHead(400).end();
    }
    if (req.headers['x-forwarded-proto'] !== 'https' || (hotel && host !== hotelHost)) {
      const origin = hotel ? hotelOrigin : study.origin;
      return res.writeHead(308, { Location: origin + req.url }).end();
    }
    if (hotel) {
      res.setHeader('X-Rexon-Revision', hotelRevision);
      await handleHotel(req, res);
    } else {
      await handleStudy(req, res);
    }
  } catch (error) {
    console.error('Request failed', error.name);
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  }
});

// The host's Next.js rewrites send its API requests to 127.0.0.1:3000.
const apiEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('REXON_')));
const api = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  env: { ...apiEnv, HOST: '127.0.0.1', PORT: '3000' }, stdio: 'inherit',
});
let closing = false;
function stop(code) {
  if (closing) return;
  closing = true;
  process.exitCode = code;
  server.close();
  api.kill('SIGTERM');
  void site.close();
  void db.end();
  setTimeout(() => process.exit(code), 9000).unref();
}
api.on('exit', () => stop(1));
api.on('error', () => stop(1));
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
for (let attempt = 0; !closing; attempt++) {
  const ready = await fetch('http://127.0.0.1:3000/api/health', { signal: AbortSignal.timeout(1500) }).catch(() => null);
  if (ready?.ok) {
    await ready.body?.cancel();
    server.listen(port, '0.0.0.0', () => console.log('Shared web server ready.'));
    break;
  }
  if (attempt >= 90) {
    console.error('Host API did not become ready.');
    stop(1);
    break;
  }
  await delay(350);
}
