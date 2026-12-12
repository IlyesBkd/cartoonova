import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {load} from './upload-harness.mjs';
const {notifyRetouch}=load('lib/hermesRetouch.ts');
const id='22222222-2222-4222-8222-222222222222';
const config={VERCEL_ENV:'production',HERMES_RETOUCH_URL:'https://hooks.example.invalid/p/cartoonova/webhooks/retouches',HERMES_RETOUCH_SECRET:'x'.repeat(48)};
test('signed minimal event, no redirects', async()=>{
 let calls=0;
 await notifyRetouch(id,7,config,async(url,init)=>{
   calls++;assert.equal(String(url),config.HERMES_RETOUCH_URL);
   assert.equal(init.redirect,'error');assert.equal(init.method,'POST');
   assert.deepEqual(JSON.parse(init.body),{type:'retouch.requested',order_id:id,retouch_id:7});
   const h=init.headers;
   assert.equal(h['X-Webhook-Signature-V2'],createHmac('sha256',config.HERMES_RETOUCH_SECRET).update(h['X-Webhook-Timestamp']+'.'+init.body).digest('hex'));
   return Response.json({status:'accepted'},{status:202});
 }).then(ok=>assert.equal(ok,true));assert.equal(calls,1);
});
test('no request for missing config, preview, invalid event or insecure URL',async()=>{
 let calls=0;const send=async()=>{calls++;throw Error()};
 for(const c of [{},{...config,VERCEL_ENV:'preview'},{...config,HERMES_RETOUCH_URL:'http://example.invalid'}]) await notifyRetouch(id,7,c,send);
 await notifyRetouch(id,undefined,config,send);await notifyRetouch('bad',7,config,send);assert.equal(calls,0);
});
test('bounded retry on outage; no retry on bad signature',async()=>{
 for(const [status,n] of [[503,3],[401,1],[0,3]]){
 let calls=0;assert.equal(await notifyRetouch(id,7,config,async()=>{calls++;if(!status)throw Error();return new Response(null,{status})}),false);assert.equal(calls,n);
 }
});
