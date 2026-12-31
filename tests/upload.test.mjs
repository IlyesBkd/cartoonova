import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load, blobMock, request, provider } from './upload-harness.mjs';
const { POST } = load('app/api/upload/route.ts', { '@vercel/blob/client': blobMock });
test('CODE-04: no context must never generate a Blob token', async () => {
  const response = await POST(request({ type: 'blob.generate-client-token', payload: { pathname: 'orders/free.jpg', clientPayload: null } }));
  assert.equal(response.status, 403);
  assert.equal(provider.generated, 0);
});
export { load, blobMock, request };
test('browser helper obtains a short context and uses only its assigned prefix', async () => {
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/upload/context');
    assert.equal(JSON.parse(options.body).purpose, 'depot');
    calls++;
    return Response.json({context:'test-context',prefix:'orders/assigned/',expiresAt:Date.now()+600000});
  };
  const uploads = [];
  try {
    const helper = load('lib/uploadClient.ts', {'@vercel/blob/client':{upload:async (...args)=>{uploads.push(args);return {url:'https://blob.invalid/synthetic.jpg'};}}});
    const file = new File(['synthetic'], '../../danger.jpg', {type:'image/jpeg'});
    await helper.uploadImage(file,{purpose:'depot',token:'signed'});
    await helper.uploadImage(file,{purpose:'depot',token:'signed'});
    assert.equal(calls,1);
    assert.match(uploads[0][0],/^orders\/assigned\/[a-f0-9-]+\.jpg$/);
    assert.match(uploads[1][0],/^orders\/assigned\/[a-f0-9-]+\.jpg$/);
    assert.notEqual(uploads[0][0],uploads[1][0]);
    assert.equal(uploads[0][2].clientPayload,'test-context');
  } finally {globalThis.fetch=oldFetch;}
});
test('browser helper recovers when a context refresh fails', async()=>{
 const previous=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;if(calls===2)return Response.json({},{status:503});return Response.json({context:'x',prefix:'orders/test/',expiresAt:Date.now()+1000});};
 try{
  const helper=load('lib/uploadClient.ts',{'@vercel/blob/client':{upload:async()=>({url:'https://blob.invalid/test'})}});
  const file=new File(['synthetic'],'a.jpg',{type:'image/jpeg'});
  const scope={purpose:'checkout',product:'simpson'};
  await helper.uploadImage(file,scope);
  await helper.uploadImage(file,scope);
  assert.equal(calls,3);
 }finally{globalThis.fetch=previous;}
});
test('parallel checkout product uploads establish one cookie session before issuing another context',async()=>{
 const previous=globalThis.fetch;let calls=0,release;
 const firstGate=new Promise(r=>{release=r;});
 globalThis.fetch=async()=>{calls++;if(calls===1)await firstGate;return Response.json({context:'x',prefix:'orders/test/',expiresAt:Date.now()+600000});};
 try {
  const helper=load('lib/uploadClient.ts',{'@vercel/blob/client':{upload:async()=>({url:'https://blob.invalid/test'})}});
  const file=new File(['synthetic'],'a.jpg',{type:'image/jpeg'});
  const a=helper.uploadImage(file,{purpose:'checkout',product:'simpson'});
  const b=helper.uploadImage(file,{purpose:'checkout',product:'naruto'});
  await new Promise(r=>setImmediate(r));
  assert.equal(calls,1,'second context must await the first Set-Cookie response');
  release();await Promise.all([a,b]);assert.equal(calls,2);
 }finally{release();globalThis.fetch=previous;}
});
test('fabricated context cannot authorize a provider token', async () => {
  const before = provider.generated;
  const response = await POST(request({ type: 'blob.generate-client-token', payload: { pathname: 'final/stolen.jpg', clientPayload: 'fabricated' } }));
  assert.equal(response.status, 403);
  assert.equal(provider.generated, before);
});

test('IP change mid-session: a refused grant retries once with a fresh context', async () => {
  const previous = globalThis.fetch; const seen = []; let contexts = 0, grants = 0;
  globalThis.fetch = async (url, options) => {
    const u = String(url); seen.push(u);
    if (u === '/api/upload/context') { contexts++; return Response.json({ context: 'c' + contexts, prefix: 'orders/00000000-0000-4000-8000-00000000000' + contexts + '/', expiresAt: Date.now() + 600000, provider: 'vps' }); }
    if (u === '/api/upload/vps-grant') { grants++; const b = JSON.parse(options.body);
      if (b.context === 'c1') return Response.json({ error: 'Contexte expiré ou invalide.' }, { status: 403 });
      return Response.json({ url: 'https://stockage.invalid/put', grant: 'g', reference: 'vps://private/' + b.pathname }); }
    if (u.startsWith('https://stockage.invalid/')) return new Response(null, { status: 200 });
    if (u === '/api/upload/complete') return Response.json({ ok: true });
    throw new Error('unexpected ' + u);
  };
  try {
    const helper = load('lib/uploadClient.ts', { '@vercel/blob/client': { upload: async () => ({ url: 'x' }) } });
    const file = new File(['synthetic'], 'a.jpg', { type: 'image/jpeg' });
    const r = await helper.uploadImage(file, { purpose: 'depot', token: 'signed' });
    assert.equal(contexts, 2); assert.equal(grants, 2);
    assert.ok(r.url.includes('000000000002/'));
  } finally { globalThis.fetch = previous; }
});
test('a real quota (429) is not retried and says so', async () => {
  const previous = globalThis.fetch; let contexts = 0;
  globalThis.fetch = async (url) => {
    if (String(url) === '/api/upload/context') { contexts++; return Response.json({ context: 'c', prefix: 'orders/p/', expiresAt: Date.now() + 600000, provider: 'vps' }); }
    if (String(url) === '/api/upload/vps-grant') return Response.json({}, { status: 429 });
    throw new Error('unexpected');
  };
  try {
    const helper = load('lib/uploadClient.ts', { '@vercel/blob/client': { upload: async () => ({ url: 'x' }) } });
    await assert.rejects(helper.uploadImage(new File(['s'], 'a.jpg', { type: 'image/jpeg' }), { purpose: 'depot', token: 'signed' }), /aujourd'hui/);
    assert.equal(contexts, 1);
  } finally { globalThis.fetch = previous; }
});

test('unsupported files never create a context and a transient completion retry does not duplicate the transfer', async () => {
  const previous = globalThis.fetch;
  const seen = [];
  const completed = [];
  globalThis.fetch = async (url, options) => {
    seen.push(url);
    if (url === '/api/upload/context') return Response.json({
      context: 'c', provider: 'vps', prefix: 'orders/00000000-0000-4000-8000-000000000001/', expiresAt: Date.now() + 600000,
    });
    if (url === '/api/upload/vps-grant') {
      const { pathname } = JSON.parse(options.body);
      return Response.json({ url: 'https://stockage.invalid/put', grant: 'g', reference: 'vps://private/' + pathname });
    }
    if (url === 'https://stockage.invalid/put') return new Response(null, { status: 201 });
    completed.push(JSON.parse(options.body).reference);
    return completed.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ ok: true });
  };
  try {
    const helper = load('lib/uploadClient.ts', { '@vercel/blob/client': { upload: async () => { throw new Error('Unexpected fallback'); } } });
    const scope = { purpose: 'checkout', product: 'simpson' };
    await assert.rejects(helper.uploadImage(new File(['text'], 'bad.txt', { type: 'text/plain' }), scope), { code: 'format' });
    assert.equal(seen.length, 0);
    const uploaded = await helper.uploadImage(new File(['photo'], 'a.jpg', { type: 'image/jpeg' }), scope);
    assert.deepEqual(seen, ['/api/upload/context', '/api/upload/vps-grant', 'https://stockage.invalid/put', '/api/upload/complete', '/api/upload/complete']);
    assert.deepEqual(completed, [uploaded.url, uploaded.url]);
  } finally { globalThis.fetch = previous; }
});

for (const pannes of [2, 9]) test(`network failures: two automatic retries, then a precise diagnostic without customer data (${pannes} failures)`, async t => {
  const previous = globalThis.fetch, previousTimeout = globalThis.setTimeout; let puts = 0; const pauses = [];
  t.after(() => { globalThis.fetch = previous; globalThis.setTimeout = previousTimeout; });
  // Only the wait between two attempts is shortened; request deadlines keep their real delay.
  globalThis.setTimeout = (f, ms, ...a) => { if (ms === 3000) { pauses.push(ms); ms = 0; } return previousTimeout(f, ms, ...a); };
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    if (u === '/api/upload/context') return Response.json({ context: 'c', prefix: 'orders/00000000-0000-4000-8000-000000000001/', expiresAt: Date.now() + 600000, provider: 'vps' });
    if (u === '/api/upload/vps-grant') { const b = JSON.parse(options.body); return Response.json({ url: 'https://stockage.invalid/put', grant: 'g', reference: 'vps://private/' + b.pathname }); }
    if (u.startsWith('https://stockage.invalid/')) { if (++puts <= pannes) throw new TypeError('Failed to fetch secret.jpg'); return new Response(null, { status: 200 }); }
    return Response.json({ ok: true });
  };
  const diagnostic = load('lib/diagnosticPhoto.ts');
  const { diagnosticEchecPhoto } = diagnostic;
  const helper = load('lib/uploadClient.ts', { '@vercel/blob/client': { upload: async () => ({ url: 'x' }) }, './diagnosticPhoto': diagnostic });
  const envoi = helper.uploadImage(new File([new Uint8Array(2048)], 'secret.jpg', { type: 'image/jpeg' }), { purpose: 'depot', token: 'signed' });
  if (pannes === 2) assert.match((await envoi).url, /^vps:/);
  else {
    const erreur = await envoi.then(() => assert.fail('must fail'), e => e);
    const { duration_ms, ...reste } = diagnosticEchecPhoto(erreur);
    assert.equal(typeof duration_ms, 'number');
    assert.deepEqual(reste, { upload_step: 'transfert', error_type: 'TypeError', http_status: null, size_kb: 2, attempts: 3 });
  }
  assert.equal(puts, 3); assert.deepEqual(pauses, [3000]);
});
