import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './upload-harness.mjs';

test('pending support uses one request-scoped client for the list and drafts, including on failure', async () => {
  const events = [];
  let allowed = false, missing = false;
  const client = async () => {
    events.push('list');
    return [{ id: 'one' }, { id: 'two' }];
  };
  const { GET } = load('app/api/support/prepared-pending/route.ts', {
    '@/lib/adminAuth': { refuserSiPasAdmin: async () => allowed ? null : new Response(null, { status: 401 }) },
    '@/lib/db': {
      sql: client,
      async withFreshDatabaseClient(run) {
        events.push('open');
        try { return await run(client); }
        finally { events.push('close'); }
      },
    },
    '@/lib/supportPreparedReplies': {
      async readPreparedSupportReply(id, db) {
        events.push(db === client ? id : 'wrong client');
        if (missing && id === 'two') throw new Error('incomplete draft');
        return { id, attachments: [] };
      },
    },
  });
  const read = () => GET(new Request('https://local.invalid/api/support/prepared-pending'));
  assert.equal((await read()).status, 401);
  assert.deepEqual(events, []);
  allowed = true;
  const response = await read();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).map(draft => draft.id), ['one', 'two']);
  assert.deepEqual(events.splice(0), ['open', 'list', 'one', 'two', 'close']);
  missing = true;
  const failure = await read();
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(events, ['open', 'list', 'one', 'two', 'close']);
});
