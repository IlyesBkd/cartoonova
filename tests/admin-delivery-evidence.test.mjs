import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './upload-harness.mjs';

const id = 'abcdabcd-1111-4444-8888-000000000001';
const portrait = `vps://private/final/${id}/${id}.png`;
const recipient = 'reader@example.invalid';
const at = '2026-02-01T12:00:00.000Z';
const order = { id, customer_email: recipient, paid_at: '2026-01-02T00:00:00Z',
  options: { printKey: 'digital' }, final_image_url: portrait };
const history = { recipient, portraitUrl: portrait, mode: 'initial' };
const expected = state => ({ [id]: { state, at, portrait } });

function setup(t, rows, responder, denied = false) {
  const calls = [], queries = [];
  const old = process.env.RESEND_API_KEY;
  if (responder) process.env.RESEND_API_KEY = 'fake';
  else delete process.env.RESEND_API_KEY;
  t.after(() => { if (old === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = old; });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json(responder(calls.length));
  });
  const { GET } = load('app/api/orders/delivery-evidence/route.ts', {
    '@/lib/adminDeliveryEvidence': load('lib/adminDeliveryEvidence.ts'),
    '@/lib/adminAuth': { refuserSiPasAdmin: async () => denied ? new Response(null, { status: 401 }) : null },
    '@/lib/db': { withFreshDatabaseClient: fn => fn(async sql => {
      queries.push(sql.join('?'));
      if (!rows) throw Error('private');
      return rows;
    }) },
  });
  return { calls, queries, get: () => GET(new Request('https://example.invalid/api/orders/delivery-evidence')) };
}

test('guard before queries, no-store even on refusal', async t => {
  const { calls, queries, get } = setup(t, [order], () => ({}), true);
  const response = await get();
  assert.equal(response.status, 401);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual([queries, calls], [[], []]);
});

test('uncertain effect remains review without provider; no raw history', async t => {
  const { get, queries, calls } = setup(t, [{ ...order, history, effect: 'uncertain', updated_at: new Date(at) }]);
  const response = await get();
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { evidence: expected('review'), complete: false });
  assert.equal(calls.length, 0);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^\s*SELECT.*order_delivery_effects/s);
  assert.doesNotMatch(queries[0], /\b(update|insert|delete|alter)\b/i);
});

const mail = { id: 'email-1', created_at: at, to: [recipient], last_event: 'delivered',
  subject: 'Ton portrait Cartoonova est arrivé !' };
const link = `https://www.cartoonova.com/api/storage/email?ref=${encodeURIComponent(portrait)}&amp;signature=fake`;
const html = `<strong>#abcdabcd</strong><a href="${link}">HD</a><a href="https://www.cartoonova.com/bonus/sample">bonus</a>`;
const page = (...data) => ({ data, has_more: false });

test('paginates, verifies detail and caches only the same snapshot', async t => {
  const rows = [{ ...order }];
  const { get, calls } = setup(t, rows, n => [
    { data: [{ ...mail, id: 'first', subject: 'preview' }], has_more: true },
    page(mail), { ...mail, html }, page(mail), { ...mail, html },
  ][n - 1]);
  for (const response of await Promise.all([get(), get()])) {
    assert.deepEqual(await response.json(), { evidence: expected('delivered'), complete: true });
  }
  assert.equal((await (await get()).json()).complete, true);
  assert.deepEqual(calls.map(c => c.url), ['?limit=100', '?limit=100&after=first', '/email-1'].map(s => `https://api.resend.com/emails${s}`));
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
  }
  rows[0].final_image_url = portrait.replace('.png', '.jpg');
  assert.deepEqual(await (await get()).json(), { evidence: {}, complete: true });
  assert.equal(calls.length, 5);
});

test('never promotes an unrelated message, preview, old file or pair', async t => {
  const variants = [
    { html: html.replace('/bonus/', '/confirmation/') }, { html: html.replace('#abcdabcd', '#abcdabcd1') },
    { html: html.replace('.png', '.png.old') }, { html: html.replace('api/storage/email', 'other') },
    { html: html + ' · 2/2 HD' }, { to: [recipient, 'other@example.invalid'] },
    { html: html.replace('www.cartoonova.com', 'www.example.invalid') },
  ];
  const messages = variants.map((_, i) => ({ ...mail, id: `m-${i}` }));
  const { get } = setup(t, [order], n => n === 1 ? page(...messages) : { ...messages[n-2], html, ...variants[n-2] });
  assert.deepEqual((await (await get()).json()).evidence, {});
});

test('only review on non-delivery; filters mismatches before detail reads', async t => {
  const bounced = { ...mail, last_event: 'bounced' };
  const { get, calls } = setup(t, [order], n => n === 1 ? page(
    { ...mail, id: 'a', created_at: order.paid_at }, { ...mail, id: 'b', to: ['not-' + recipient] }, bounced,
  ) : { ...bounced, html });
  assert.deepEqual(await (await get()).json(), { evidence: expected('review'), complete: true });
  assert.equal(calls.length, 2);
});

test('exclude physical, pairs and malformed files without contacting Resend', async t => {
  const rows = [{ ...order, options: { printKey: 'poster' } },
    { ...order, options: { ...order.options, extraDecor: true } },
    { ...order, second_image_url: portrait }, { ...order, final_image_url: 'https://example.invalid/private?sig=test' }];
  const { get, calls } = setup(t, rows, () => page());
  assert.deepEqual(await (await get()).json(), { evidence: {}, complete: true });
  assert.equal(calls.length, 0);
});

test('never attribute an old effect to the new recipient or portrait', async t => {
  const rows = [{ ...order, history, effect: 'sent', updated_at: at }];
  const { get } = setup(t, rows, () => page());
  assert.deepEqual(await (await get()).json(), { evidence: expected('review'), complete: true });
  rows[0].history = { ...history, portraitUrl: portrait + '.old' };
  assert.deepEqual((await (await get()).json()).evidence, {});
  rows[0].history = history;
  rows[0].options = { ...order.options, gift: { recipientEmail: 'gift@example.invalid' } };
  assert.deepEqual((await (await get()).json()).evidence, {});
});

test('a newer unresolved attempt is not cleared by an older delivered message', async t => {
  const rows = [{ ...order, history, effect: 'uncertain', updated_at: at }];
  const earlier = { ...mail, created_at: '2026-01-15T12:00:00Z' };
  const { get } = setup(t, rows, n => n === 1 ? page(earlier) : { ...earlier, html });
  assert.deepEqual((await (await get()).json()).evidence, expected('review'));
});

test('detail failure: stop before older successes, retain local review and hide errors', async t => {
  const rows = [{ ...order, history, effect: 'sending', updated_at: at }];
  const { get, calls } = setup(t, rows, n => {
    if (n === 1) return page(mail, { ...mail, id: 'older' });
    throw Error('private');
  });
  assert.deepEqual(await (await get()).json(), { evidence: expected('review'), complete: false });
  assert.equal(calls.length, 2);
});

test('bounded pages, negative cache and incomplete result', async t => {
  const { get, calls } = setup(t, [order], n => ({ has_more: true, data: [{ ...mail, id: `other-${n}`, subject: 'preview' }] }));
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await get()).json(), { evidence: {}, complete: false });
  assert.equal(calls.length, 5);
});

test('database failure: fail closed without calling provider', async t => {
  const { get, calls } = setup(t, null, () => page());
  const response = await get();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { evidence: {}, complete: false });
  assert.equal(calls.length, 0);
});

test('same ledger email can be delivered before its acceptance is recorded locally', async t => {
  const rows = [{ ...order, history, effect: 'sent', email_id: mail.id, updated_at: '2026-02-01T12:00:01Z' }];
  const { get } = setup(t, rows, n => n === 1 ? page(mail) : { ...mail, html });
  assert.deepEqual(await (await get()).json(), { evidence: expected('delivered'), complete: true });
});
