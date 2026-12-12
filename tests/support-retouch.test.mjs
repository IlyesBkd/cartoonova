import {test} from 'node:test';
import assert from 'node:assert/strict';
import {load} from './upload-harness.mjs';
const intent=()=>load('lib/supportIntent.ts');
test('extract only the new text from a direct reply, never a quote or attachment',()=>{
 const input={inReplyTo:'<reply@invalid>',from:{value:[{address:'test@example.invalid'}]},attachments:[], text:'Retirez les lunettes.\n\n> Original message'};
 assert.equal(intent().replyText(input),'Retirez les lunettes.');
 for (const change of [{text:'> Retirez les lunettes.'},{attachments:[{}]},{inReplyTo:null},{text:'https://bad.invalid'},{from:{value:[]}}]) assert.equal(intent().replyText({...input,...change}),null);
});
test('only exact, explicit intent on eligible messages upgrades a customer label',async t=>{
 const old=process.env.OPENAI_API_KEY;
 t.after(()=>{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old});
 process.env.OPENAI_API_KEY='synthetic';
 let result='retouch';
 t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:result}}]}));
 const {classifySupportMessage}=load('lib/aiClassify.ts');
 let hits=0;
 const data={fromEmail:'a@example.invalid',subject:null,bodyText:'Remove my glasses.'};
 assert.equal(await classifySupportMessage(data,()=>hits++),'customer');assert.equal(hits,1);
 assert.equal(await classifySupportMessage(data),null);
 result='customer';await classifySupportMessage(data,()=>hits++);assert.equal(hits,1);
});
test('admin conversion requires authentication and explicit identity check; webhook only after commit',async()=>{
 const events=[];let denied=true, result=17;
 const route=load('app/api/support/retouch/route.ts',{
 '@/lib/adminAuth':{requireAdmin:async()=>denied?new Response(null,{status:401}):null},
 '@/lib/db':{withFreshDatabaseClient:async f=>{const v=await f({});events.push('commit');return v}},
 '@/lib/supportRetouch':{recordSupportRetouch:async(db,args)=>{events.push(args.automatic);return result}},
 '@/lib/hermesRetouch':{notifyRetouch:async(id,n)=>{events.push(n);return true}},
 });
 const post=data=>route.POST(new Request('https://example.invalid',{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json'}}));
 const payload={orderId:'11111111-1111-4111-8111-111111111111',messageId:1,note:'Retirez les lunettes.'};
 assert.equal((await post(payload)).status,401);denied=false;
 assert.equal((await post(payload)).status,400);
 payload.verified=true;
 assert.equal((await post(payload)).status,201);assert.deepEqual(events,[false,'commit',17]);
 result=null;assert.equal((await post(payload)).status,409);assert.deepEqual(events,[false,'commit',17,false,'commit']);
});
import ts from 'typescript';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
test('IMAP reply goes to workshop once after persistence, or SAV on failed checks',async t=>{
 const keys=['IMAP_HOST','IMAP_USER','IMAP_PASSWORD'];
 for(const k of keys){const old=process.env[k];process.env[k]='synthetic';t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})}
 const events=[],api={};let saved=86,rows=[{id:42}];
 const file=ts.createSourceFile('db.ts',readFileSync('lib/db.ts','utf8'),ts.ScriptTarget.Latest,true);
 const src=file.statements.find(n=>n.name?.text==='insertSupportMessage').getText(file);
 const modules={
 './supportRetouch':{recordSupportRetouch:async(db,args)=>{events.push([args.messageId,args.note,args.automatic]);return saved}},
 './hermesRetouch':{notifyRetouch:async(id,n)=>{events.push([id,n]);return true}},
 './hermesSupport':{scheduleSupport:n=>events.push(['SAV',n])}};
 vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{
 exports:api,process:{env:{VERCEL_ENV:'production',HERMES_SUPPORT_URL:'synthetic',HERMES_RETOUCH_URL:'synthetic'}},TELEGRAM_ACTIF:false,
 ensureSupportInboxSchema:async()=>{},sql:async()=>rows,withFreshDatabaseClient:async f=>{const v=await f({});events.push('commit');return v},require:k=>modules[k]});
 class ImapFlow {async connect(){} async logout(){} async mailboxOpen(){return {uidNext:2}} async *fetch(){yield {uid:1,source:'synthetic'}}}
 const mail={inReplyTo:'<reply@invalid>',from:{value:[{address:'test@example.invalid'}]},attachments:[],text:'Retirez les lunettes.\n> https://www.cartoonova.com/api/storage/email?ref=x',date:new Date()};
 const {syncSupportInbox}=load('lib/imapSync.ts',{imapflow:{ImapFlow},mailparser:{simpleParser:async()=>mail},
 './db':{...api,getImapSyncState:async()=>({lastUid:0}),setImapSyncState:async()=>{},findOrderByOutboundMessageId:async()=>({id:'order'})},
 './aiClassify':{classifySupportMessage:async(d,mark)=>{mark?.();return 'customer'}}});
 await syncSupportInbox(); rows=[];await syncSupportInbox();
 assert.deepEqual(events,[[42,'Retirez les lunettes.',true],'commit',['order',86]]);
 rows=[{id:43}];saved=null;await syncSupportInbox();assert.deepEqual(events.at(-1),['SAV',43]);
});
test('admin distinguishes an open support request from history after a new delivery',()=>{
 const {statutCommande}=load('lib/statutCommande.ts');
 const o={paid_at:'2026-01-01',options:{printKey:'digital'},status:'PAID',photo_urls:['x'],final_image_sent_at:'2026-01-03',retouches:[{supportChannel:'email',demandeeLe:'2026-01-04'}]};
 assert.equal(statutCommande(o,{messageNonLuLe:'2026-01-04'}),'retouche');
 assert.notEqual(statutCommande({...o,final_image_sent_at:'2026-01-05'}),'retouche');
});