// Each suite gets a new socket-only cluster, independent of DATABASE_URL.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

export async function temporaryPostgres() {
  const dir = mkdtempSync(join(tmpdir(), 'rexon-pg-'));
  const data = join(dir, 'data');
  const user = 'rexon_test';
  let started = false;
  const pool = new pg.Pool({ user, host: dir, port: 5432, database: 'postgres', max: 4, ssl: false });
  async function close() {
    await pool.end();
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  }

  try {
    execFileSync('initdb', ['-D', data, '--no-locale', '-E', 'UTF8', '-U', user, '-A', 'trust']);
    execFileSync('pg_ctl', [
      '-D', data, '-l', join(dir, 'postgres.log'), '-w', 'start',
      '-o', `-p 5432 -k '${dir}' -c listen_addresses=''`,
    ]);
    started = true;
    return { pool, close };
  } catch (error) {
    await close();
    throw error;
  }
}
