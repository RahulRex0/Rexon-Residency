import { readFile } from 'node:fs/promises';

// SET LOCAL keeps the pool's normal search path intact. Never fall back to public.
// A waiting writer must take a fresh snapshot *after* the preceding hold/block
// commits, so the lock and the inventory INSERT are separate SQL statements.
async function transaction(pool, write, work) {
  const client = await pool.connect();
  try {
    await client.query(`
      BEGIN ISOLATION LEVEL READ COMMITTED ${write ? 'READ WRITE' : 'READ ONLY'};
      SET LOCAL search_path TO rexon, pg_temp;
      SET LOCAL lock_timeout TO '5s';
      ${write ? "SELECT pg_advisory_xact_lock(hashtext('rexon'), hashtext('inventory'))" : ''}
    `);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(pool) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await transaction(pool, true, client => client.query(schema));
}

// This supports just the fixed SQL in worker/index.ts. The Worker binds only
// strings, integers and null. The VALUES CTE needs explicit types for its counts.
function statement(pool, sql, values = []) {
  const execute = async client => {
    let index = 0;
    const text = sql
      .replace(/\bAS (checkIn|checkOut|guestName)\b/g, 'AS "$1"')
      .replace(/\?/g, () => {
        const value = values[index++];
        return '$' + index + (Number.isSafeInteger(value) ? '::bigint' : '');
      });
    const { rows, fields, rowCount } = await client.query(text, values);
    // pg returns bigint timestamps/counts and numeric totals as strings.
    // Convert only these result fields, never install a process-wide parser.
    for (const { name, dataTypeID } of fields) {
      if (dataTypeID !== 20 && dataTypeID !== 1700) continue;
      for (const row of rows) {
        if (row[name] != null) row[name] = Number(row[name]);
      }
    }
    return { results: rows, meta: { changes: rowCount } };
  };
  return {
    bind: (...args) => statement(pool, sql, args),
    async first() {
      const { results } = await transaction(pool, false, execute);
      return results[0] ?? null;
    },
    all: () => transaction(pool, false, execute),
    run: () => transaction(pool, true, execute),
    execute,
  };
}

export function createDatabase(pool) {
  return {
    prepare: sql => statement(pool, sql),
    batch: statements => transaction(pool, true, async client => {
      const results = [];
      for (const operation of statements) results.push(await operation.execute(client));
      return results;
    }),
  };
}
