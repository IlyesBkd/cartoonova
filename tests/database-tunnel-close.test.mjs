import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { database } from './order-delivery-harness.mjs';
import { load } from './upload-harness.mjs';

test('a fresh PostgreSQL client closes its forwarded stream on success and failure', async t => {
  const pg = await database();
  const target = new URL(pg.connectionUrl);
  const channels = [];
  const env = {
    VERCEL: '1', DATABASE_URL: pg.connectionUrl,
    DATABASE_SSH_HOST: 'fixture', DATABASE_SSH_USER: 'fixture',
    DATABASE_SSH_PRIVATE_KEY: 'fixture', DATABASE_SSH_HOST_KEY_SHA256: 'a'.repeat(64),
  };
  const old = { ...process.env };
  t.after(async () => {
    for (const { stream, wire } of channels) {
      stream.destroy();
      wire.destroy();
    }
    for (const name of Object.keys(env)) {
      if (old[name] === undefined) delete process.env[name];
      else process.env[name] = old[name];
    }
    await pg.close();
  });
  assert.equal(target.hostname, '127.0.0.1');
  assert.notEqual(target.port, '5432');
  Object.assign(process.env, env);

  // Exercise the real postgres.js shutdown protocol against disposable PostgreSQL.
  // Like ssh2, expose a Duplex rather than net.Socket's readyState.
  class Client extends EventEmitter {
    connect() { this.emit('ready'); }
    forwardOut(_source, _port, host, port, callback) {
      assert.equal(host, target.hostname);
      assert.equal(Number(port), Number(target.port));
      const wire = createConnection({ host, port }, () => {
        wire.off('error', callback);
        const stream = Duplex.from({ readable: wire, writable: wire });
        channels.push({ wire, stream });
        callback(null, stream);
      });
      wire.once('error', callback);
    }
    end() {}
  }
  const { withFreshDatabaseClient } = load('lib/db.ts', { ssh2: { Client } });
  for (const [role, shouldFail] of [[undefined, false], ['delivery', false], [undefined, true]]) {
    let pid;
    const run = withFreshDatabaseClient(async sql => {
      const [row] = await sql`SELECT pg_backend_pid() AS pid`;
      pid = row.pid;
      if (shouldFail) throw new Error('test interruption');
      return pid;
    }, role);
    if (shouldFail) await assert.rejects(run, /test interruption/);
    else assert.equal(await run, pid);

    // Check actual closure instead of asserting an elapsed time on busy CI runners.
    const { stream } = channels.at(-1);
    assert.ok(stream.writableFinished, 'the driver must end the channel');
    assert.ok(stream.closed, 'the SSH channel should be closed before returning');
    const [row] = await pg.db`SELECT count(*)::int AS remaining FROM pg_stat_activity WHERE pid = ${pid}`;
    assert.equal(row.remaining, 0);
  }
  assert.equal(channels.length, 3);
});
