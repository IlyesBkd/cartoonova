import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {load} from './upload-harness.mjs';
const cfg={VERCEL_ENV:'production',HERMES_SUPPORT_URL:'https://files.cartoonova.com/p/cartoonova/webhooks/support',HERMES_SUPPORT_SECRET:'x'.repeat(48)};
test('support: signed identifiers only, no preview, no automated messages',async()=>{
 const {notifySupport}=load('lib/hermesSupport.ts');
 const calls=[];
 const send=async(url,opt)=>{calls.push({url,opt});return Response.json({status:'accepted'},{status:202})};
 for(const [id,channel,category] of [[12,'chat','customer'],[13,'email',null],[14,'contact','customer'],[15,'email','spam'],[16,'email','notification'],[0,'chat','customer']])await notifySupport(id,channel,'test@example.invalid',category,cfg,send);
 await notifySupport(17,'chat','test@example.invalid','customer',{...cfg,VERCEL_ENV:'preview'},send);
 assert.equal(calls.length,3);
 for(const {url,opt} of calls){assert.equal(String(url),cfg.HERMES_SUPPORT_URL);assert.equal(opt.redirect,'error');const p=JSON.parse(opt.body);assert.deepEqual(Object.keys(p).sort(),['channel','group','message_id','type']);assert.equal(p.type,'support.received');assert.match(p.group,/^[a-f0-9]{32}$/);assert.equal(opt.headers['X-Webhook-Signature-V2'],createHmac('sha256',cfg.HERMES_SUPPORT_SECRET).update(opt.headers['X-Webhook-Timestamp']+'.'+opt.body).digest('hex'));}
});

for (const [name, outcomes, expected] of [
 ['recovers after a network error and a 429', ['offline', 429, 'accepted'], true],
 ['stops after three server errors', [503, 503, 503], false],
 ['does not retry a 401', [401], false],
 ['accepts a duplicate acknowledgment without retrying', ['duplicate'], true],
]) {
 test(`support: ${name}`, async t => {
  const {notifySupport} = load('lib/hermesSupport.ts');
  t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
  const bodies = [];
  const send = async (url, options) => {
   const outcome = outcomes[bodies.length];
   bodies.push(options.body);
   if (outcome === 'offline') throw Error('offline');
   if (typeof outcome === 'number') return new Response(null, {status: outcome});
   return Response.json({status: outcome}, {status: outcome === 'accepted' ? 202 : 200});
  };
  const confirmed = await notifySupport(12, 'chat', 'test@example.invalid', 'customer', cfg, send);
  assert.equal(confirmed, expected);
  assert.equal(bodies.length, outcomes.length);
  assert.equal(new Set(bodies).size, 1, 'retries must preserve the payload');
 });
}

test('chat dispatches only for the inserted row; hook failure does not reject saved requests',async t=>{
 for (const [key, value] of Object.entries(cfg)) {
  const previous = process.env[key];
  t.after(() => {
   if (previous === undefined) delete process.env[key];
   else process.env[key] = previous;
  });
  process.env[key] = value;
 }
 const calls = [];
 let inserts = 0;
 const api = load('app/api/chat/route.ts', {
  '@/lib/db': {sql: async () => [{inserted: inserts++ === 0, id: 81}]},
  '@/lib/hermesSupport': {scheduleSupport(...args) {
   calls.push(args);
   throw Error('offline');
  }},
 });
 const body = JSON.stringify({email: 'visitor@example.invalid', message: 'Hi', idempotencyKey: '11111111-1111-4111-8111-111111111111'});
 for (let i = 0; i < 2; i++) {
  const response = await api.POST(new Request('https://example.invalid', {method: 'POST', body}));
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [[81, 'chat', 'visitor@example.invalid', 'customer']]);
 }
});

import ts from 'typescript';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('IMAP and contact dispatch after insertion, never on duplicate',async()=>{
 const file=ts.createSourceFile('db.ts',readFileSync('lib/db.ts','utf8'),ts.ScriptTarget.Latest,true);
 const src=file.statements.find(n=>n.name?.text==='insertSupportMessage').getText(file);
 const out={},events=[];let rows=[];
 vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{
  exports:out,process:{env:cfg},TELEGRAM_ACTIF:false,ensureSupportInboxSchema:async()=>{},sql:async()=>rows,
  require:()=>({scheduleSupport:(id,channel)=>events.push([id,channel])})});
 for(const messageId of ['<mail@fixture.invalid>','contact-123']){
  const msg={messageId,receivedAt:new Date(),fromEmail:'test@example.invalid',category:'customer'};
  rows=[{id:42}];await out.insertSupportMessage(msg);rows=[];await out.insertSupportMessage(msg);
 }
 assert.deepEqual(events,[[42,'email'],[42,'contact']]);
});
