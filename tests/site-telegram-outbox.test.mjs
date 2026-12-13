import assert from 'node:assert/strict';
import {test,before,after,beforeEach,afterEach} from 'node:test';
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {tmpdir} from 'node:os';
import net from 'node:net';
import postgres from 'postgres';
import {load as loadWithProductionFlag} from './upload-harness.mjs';
const legacyFlag = { TELEGRAM_ACTIF: true };
const load = (file, mocks) => loadWithProductionFlag(file, {
 './telegram': legacyFlag,
 '@/lib/telegram': legacyFlag,
 ...mocks,
});
const root=path.resolve(import.meta.dirname,'..'), runtime=mkdtempSync(path.join(tmpdir(),'tg-')),bin=execFileSync('pg_config',['--bindir'],{encoding:'utf8'}).trim();
const pg=(cmd,args)=>execFileSync(path.join(bin,cmd),args,{timeout:15000,stdio:'pipe'});
let db,started=false;
before(async()=>{
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));assert.notEqual(port,5432);
 pg('initdb',['-D',path.join(runtime,'pg'),'-U','chat_test','--auth=trust','--no-locale','--encoding=UTF8']);pg('pg_ctl',['-D',path.join(runtime,'pg'),'-l',path.join(runtime,'pg.log'),'-o',`-h 127.0.0.1 -p ${port} -k ${runtime}`,'-w','start']);started=true;
 db=postgres(`postgresql://chat_test@127.0.0.1:${port}/postgres`,{prepare:false,onnotice(){}});
 const migration=path.join(root,'migrations/20261204_site_telegram.sql');
 if(existsSync(migration)) {const conn=await db.reserve();try{await conn.unsafe(readFileSync(migration,'utf8'));}finally{conn.release();}}
});
after(async()=>{if(db)await db.end();if(started)pg('pg_ctl',['-D',path.join(runtime,'pg'),'-m','fast','-w','stop']);rmSync(runtime,{recursive:true,force:true});});
const originalEnvironment=process.env;
beforeEach(()=>{process.env={...originalEnvironment,CARTOONOVA_NOTIFY_TELEGRAM_TOKEN:'fixture',CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID:'9189334753',CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID:'5303154438',DISCORD_WEBHOOK_URL:'https://discord.invalid'};});
afterEach(()=>{process.env=originalEnvironment;});
const chat={type:'private',id:5303154438}, bot=9189334753, topic=28206;
async function fixture(t,key,send){
 assert.ok(existsSync(path.join(root,'lib/siteTelegramSender.ts')), 'durable sender installed');
 const fresh=()=>load('lib/siteTelegramSender.ts',{'./db':{sql:db}}); const mod=fresh();
 for(const [k,v] of Object.entries({TOKEN:'fixture',CHAT_ID:String(chat.id),BOT_ID:String(bot)}))process.env['CARTOONOVA_NOTIFY_TELEGRAM_'+k]=v;
 let sends=0;
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
 const method=url.split('/').at(-1);
 if(method==='getMe') return Response.json({ok:true,result:{id:bot,is_bot:true}});
 if(method==='getChat') return Response.json({ok:true,result:chat});
 assert.equal(method,'sendMessage');sends++;return send(sends,JSON.parse(opts.body));});
 const intent={method:'sendMessage',topic,text:'Fixture'};
 await Promise.all([mod.enqueue(key,intent),mod.enqueue(key,intent)]);
 return {drain:()=>fresh().drainOne(key),count:()=>sends,row:async()=>(await db`select * from site_telegram_outbox where event_key=${key}`)[0]};
}
test('provider refusal survives sender restart, retries at ten minutes and records one exact receipt',async t=>{
 const key='fixture:retry', f=await fixture(t,key,(n,body)=>{assert.equal(body.message_thread_id,topic);return n===1?Response.json({ok:false,error_code:429},{status:429}):Response.json({ok:true,result:{from:{is_bot:true,id:bot},chat,message_thread_id:topic,message_id:777,text:'Fixture'}})});
 await Promise.all([f.drain(),f.drain()]);assert.equal(f.count(),1);assert.equal((await f.row()).state,'pending');
 const [{delay}]=await db`select extract(epoch from due_at-now())::int delay from site_telegram_outbox where event_key=${key}`;assert.ok(delay>=597 && delay<=600);
 await f.drain();assert.equal(f.count(),1);await db`update site_telegram_outbox set due_at=now() where event_key=${key}`;
 await Promise.all([f.drain(),f.drain()]);await f.drain();assert.equal(f.count(),2);const row=await f.row();assert.equal(row.state,'sent');assert.deepEqual(row.receipt,{bot_id:bot,chat_id:chat.id,topic_id:topic,message_id:777,method:'sendMessage'});
});
test('ambiguous response or expired dispatch cannot be claimed again',async t=>{
 const key='fixture:lost', f=await fixture(t,key,()=>{throw Error('response lost')});await f.drain();
 assert.equal((await f.row()).state,'unknown');await db`update site_telegram_outbox set due_at=now() where event_key=${key}`;await f.drain();assert.equal(f.count(),1);
 await db`update site_telegram_outbox set state='sending',due_at=now() where event_key=${key}`;await f.drain();assert.equal((await f.row()).state,'unknown');assert.equal(f.count(),1);
});
test('a changed preview is cancelled without issuing a Telegram write',async t=>{
 const key='fixture:stale';const {enqueue,drainOne}=load('lib/siteTelegramSender.ts',{'./db':{sql:db,getOrderById:async()=>null}});
 await enqueue(key,{method:'sendPhoto',topic,orderId:'deadbeef-0000-4000-8000-000000000000',version:'not-the-original'});
 t.mock.method(globalThis,'fetch',async url=>{assert.ok(!url.includes('/send'));return Response.json({ok:true,result:url.endsWith('getMe')?{is_bot:true,id:bot}:chat})});
 await drainOne(key);assert.equal((await db`select state from site_telegram_outbox where event_key=${key}`)[0].state,'cancelled');
});
test('durable cutover never calls the legacy sender and Discord remains independent',async t=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';process.env.DISCORD_WEBHOOK_URL='https://discord.invalid';
 const requests=[], queued=[], drained=[];
 t.mock.method(globalThis,'fetch',async url=>{requests.push(url);return new Response(null,{status:204})});
 const {alerteDiscord}=load('lib/discord.ts',{'./siteTelegramSender':{enqueue:async(...x)=>queued.push(x),drainOne:async k=>drained.push(k)}});
 await alerteDiscord({eventKey:'fixture:event',titre:'Unknown private title',couleur:1,champs:[]});
 assert.deepEqual(requests,['https://discord.invalid']);assert.deepEqual(queued,[['fixture:event',{method:'sendMessage',topic:28204,text:'Notification Cartoonova'}]]);assert.deepEqual(drained,['fixture:event']);
 delete process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX;
});
test('concurrent payment finalization confirms once by email and creates no Telegram alert', async () => {
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX = '1';
 const id = 'deadbeef-0000-4000-8000-000000000010';
 await db`create table if not exists orders(id uuid primary key, paid_at timestamptz, status text)`;
 await db`insert into orders values(${id}, null, 'PENDING')`;
 await db`create table email_outbox(event_key text primary key, payload jsonb)`;
 const {payerAvecConfirmation} = load('lib/emailOutbox.ts', {
  './db': {sql: db}, './envoiEmail': {}, './analyticsServeur': {}, './evenementsMesure': {},
 });
 const outcomes = await Promise.all([payerAvecConfirmation(id, {}), payerAvecConfirmation(id, {})]);
 assert.equal(outcomes.filter(Boolean).length, 1);
 const [order] = await db`select paid_at, status from orders where id=${id}`;
 assert.ok(order.paid_at);
 assert.equal(order.status, 'PAID');
 assert.equal((await db`select event_key from email_outbox where event_key=${'order:' + id}`).length, 1);
 assert.equal((await db`select event_key from site_telegram_outbox where event_key=${'paid:' + id}`).length, 0);
});
test('committed depot and client response get different stable queue handles; repeated mutations do nothing',async()=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';process.env.VERCEL='1';process.env.DATABASE_URL='postgres://localhost/unused';
 const id='deadbeef-0000-4000-8000-000000000011';const lib=load('lib/db.ts',{'postgres':()=>db,'./photoOwnership':{validatePhotoOwnership:async()=>null},'./retouches':{assurerSchemaRetouches:async()=>{}}});
 await db`create table if not exists orders(id uuid primary key, paid_at timestamptz,status text)`;
 await db`alter table orders add fournisseur_ref text, add options jsonb default '{}', add photo_urls jsonb default '[]',add poster_confirmation_message_id text default 'provider',add poster_confirmation_sent_at timestamptz,add poster_confirmation_status text,add poster_confirmation_token text,add final_image_url text,add poster_confirmation_image_url text,add customer_email text,add poster_confirmation_email text,add poster_confirmation_responded_at timestamptz,add poster_confirmation_note text,add poster_confirmation_photos jsonb`;
 await db`insert into orders(id,paid_at,status) values(${id},now(),'PAID')`;
 const first=await lib.enregistrerPhotosCommande(id,['fixture-photo']);assert.ok(first.telegramKey);
 const second=await lib.enregistrerPhotosCommande(id,['fixture-photo']);assert.equal(second.changed,false);
 await db`update orders set poster_confirmation_token='fixture',poster_confirmation_email='fixture@example.invalid',customer_email='fixture@example.invalid',poster_confirmation_image_url='fixture',final_image_url='fixture',poster_confirmation_sent_at=now(),options='{"printKey":"digital"}' where id=${id}`;
 const reply=await lib.recordPosterConfirmationResponse('fixture','confirmed',null,[],null);assert.ok(reply.telegramKey);assert.notEqual(first.telegramKey,reply.telegramKey);
 assert.equal((await lib.recordPosterConfirmationResponse('fixture','confirmed',null,[],null)).changed,false);
 const rows=await db`select payload from site_telegram_outbox where event_key like ${'%'+id+'%'}`;assert.equal(rows.length,2);assert.ok(rows.some(r=>r.payload.text.includes('1 photo reçue')));assert.ok(rows.some(r=>r.payload.text.includes('Portrait validé')));
 delete process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX;
});
test('only winning retouches admit an immutable original, never a generic Telegram intent',async()=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';process.env.VERCEL='1';process.env.DATABASE_URL='postgres://localhost/unused';
 const lib=load('lib/db.ts',{'postgres':()=>db,'./photoOwnership':{validatePhotoOwnership:async()=>null},'./retouches':{assurerSchemaRetouches:async()=>{}}});
 await db`create table retouches(id serial primary key,order_id uuid,note text,photos jsonb)`;
 const id='deadbeef-0000-4000-8000-000000000012';
 await db`insert into orders(id,paid_at,status,poster_confirmation_token,poster_confirmation_email,customer_email,poster_confirmation_image_url,final_image_url,poster_confirmation_sent_at) values(${id},now(),'PAID','ret-test','fixture','fixture','image','image',now())`;
 const migration=path.join(root,'migrations/20261204_retouch_telegram.sql');assert.ok(existsSync(migration),'dedicated intent migration exists');const conn=await db.reserve();try{await conn.unsafe(readFileSync(migration,'utf8'));}finally{conn.release();}
 await db.unsafe(readFileSync(path.join(root,'migrations/20261204_retouch_telegram_printer.sql'),'utf8'));
 await db`update orders set fournisseur_ref='12345678' where id=${id}`;
 const submit=(note,date=null)=>lib.recordPosterConfirmationResponse('ret-test','changes_requested',note,[],date);
 await db`alter table retouch_telegram_intents add constraint block_fixture check(false) not valid`;
 await assert.rejects(submit('original'));assert.equal((await db`select * from retouches`).length,0);assert.equal((await db`select poster_confirmation_status as s from orders where id=${id}`)[0].s,null);
 await db`alter table retouch_telegram_intents drop constraint block_fixture`;
 const wins=await Promise.all([submit('  original  '),submit('  original  ')]);assert.equal(wins.filter(x=>x.changed).length,1);assert.ok((await submit('stale')).conflict);
 await submit('updated',wins.find(x=>x.changed).order.poster_confirmation_responded_at.toISOString());
 const rows=await db`select original_note, previous_status from retouch_telegram_intents order by retouch_id`;assert.deepEqual([...rows],[{original_note:'  original  ',previous_status:null},{original_note:'updated',previous_status:'changes_requested'}]);
 assert.deepEqual((await db`select printer_ordered from retouch_telegram_intents`).map(x=>x.printer_ordered),[true,true]);
 await assert.rejects(db`update retouch_telegram_intents set original_note='replacement'`);assert.equal((await db`select * from site_telegram_outbox where event_key like ${'%'+id+'%'}`).length,0);
});
test('anonymous low review commits one safe generic alert with its actual DB id',async()=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';
 await db`create table reviews(id serial primary key,order_id text,auteur text,locale text,note int,texte text,verifie boolean,statut text,modere_le timestamptz)`;
 const {deposerAvis}=load('lib/reviewsDb.ts',{'./db':{runtimeSchemaBootstrapEnabled:false,withFreshDatabaseClient:fn=>fn(db)}});
 const review=await deposerAvis({orderId:null,auteur:'Fixture',locale:'fr',note:2,texte:'Private fixture',verifie:false});
 const [row]=await db`select payload from site_telegram_outbox where event_key=${'review:'+review.id}`;assert.deepEqual(row?.payload,{topic,method:'sendMessage',text:'⭐ Avis a traiter'});
 delete process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX;
});
test('sender health authenticates and never dispatches; drains report held unknowns',async()=>{
 assert.ok(existsSync(path.join(root,'app/api/cron/site-telegram/route.ts')),'dedicated drain available');
 process.env.SITE_TELEGRAM_DRAIN_SECRET='internal-fixture';let n=0,verified=0;
 const r=load('app/api/cron/site-telegram/route.ts',{'@/lib/db':{sql:db},'@/lib/siteTelegramSender':{verifyDestination:async()=>{verified++},drainOne:async()=>++n===1,enrichOne:async()=>false}});
 assert.equal((await r.POST(new Request('https://site.invalid'))).status,401);assert.equal(n,0);
 const req=new Request('https://site.invalid',{headers:{authorization:'Bearer internal-fixture'}});
 assert.equal((await r.GET(req)).status,200);assert.equal(n,0);assert.equal(verified,1);
 await db`insert into site_telegram_outbox(event_key,payload,state) values('fixture:held','{}','unknown')`;const [{held}]=await db`select count(*)::int held from site_telegram_outbox where state='unknown'`;
 const resp=await r.POST(req);assert.equal(resp.status,503);const body=await resp.json();assert.equal(body.unknown,held);assert.equal(body.processed,1);
});
test('DNS/connect refusal before HTTP is known non-delivery; wrong bot receipt is ambiguous',async t=>{
 const key='fixture:network', f=await fixture(t,key,n=>{if(n===1)throw new TypeError('fetch failed',{cause:Object.assign(new Error(),{code:'ENOTFOUND'})});return Response.json({ok:true,result:{chat,from:{is_bot:true,id:bot+1},message_thread_id:topic,message_id:11,text:'Fixture'}})});
 await f.drain();assert.equal((await f.row()).state,'pending');await db`update site_telegram_outbox set due_at=now() where event_key=${key}`;await f.drain();assert.equal((await f.row()).state,'unknown');await f.drain();assert.equal(f.count(),2);
});
test('retouch sends deterministic facts first, translates only for an edit of that exact receipt',async t=>{
 const {recordOrderIntent}=load('lib/siteTelegramIntent.ts');const order={id:'deadbeef-0000-4000-8000-000000000099',options:{},poster_confirmation_responded_at:'2026-01-01T01:02:03Z',poster_confirmation_note:'make the shirt blue'};
 const key=await recordOrderIntent(db,{type:'reponse',commande:order,avant:null,maintenant:'changes_requested'});
 const sender=load('lib/siteTelegramSender.ts',{'./db':{sql:db,getOrderById:async()=>order}});const calls=[];
 process.env.OPENAI_API_KEY='fixture';t.mock.method(globalThis,'fetch',async(url,opts)=>{
 const m=url.split('/').at(-1),body=JSON.parse(opts.body);calls.push(m);
 if(m==='completions')return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({fr:'Modifier la chemise en bleu.'})}}]});
 if(m==='getMe')return Response.json({ok:true,result:{id:bot,is_bot:true}});if(m==='getChat')return Response.json({ok:true,result:chat});
 if(m==='editMessageText'){assert.equal(body.message_id,987);assert.match(body.text,/Modifier la chemise en bleu/)}else{assert.equal(m,'sendMessage');assert.doesNotMatch(body.text,/Modifier la chemise/)}
 return Response.json({ok:true,result:{from:{id:bot,is_bot:true},chat,message_thread_id:topic,message_id:987,text:body.text}});
 });await sender.drainOne(key);assert.deepEqual(calls,['getMe','getChat','sendMessage']);assert.equal(typeof sender.enrichOne,'function');
 await sender.enrichOne();await sender.enrichOne();assert.equal(calls.filter(m=>m==='editMessageText').length,1);assert.equal(calls.filter(m=>m==='sendMessage').length,1);
 assert.equal((await db`select enrichment from site_telegram_outbox where event_key=${key}`)[0].enrichment,'edited');delete process.env.OPENAI_API_KEY;
});
test('durable print sends exactly one downloadable approved photo; private content is not persisted',async t=>{
 const {default:sharp}=await import('sharp');const bytes=await sharp({create:{width:8,height:10,channels:3,background:'red'}}).png().toBuffer();
 const origin='https://fixture.public.blob.vercel-storage.com',art=origin+'/final/fixture.png',when='2026-01-01T00:00:00Z';process.env.FINAL_IMAGE_STORAGE_ORIGIN=origin;
 const order={id:'deadbeef-0000-4000-8000-000000000055',status:'PAID',paid_at:when,customer_email:'fixture@example.invalid',customer_name:'Private Fixture',customer_address:'Fixture street',options:{printKey:'framed',city:'Ville Test',postalCode:'00000',country:'FR'},photo_urls:['synthetic-source'],final_image_url:art,poster_confirmation_image_url:art,poster_confirmation_token:'fixture-private-cap',poster_confirmation_email:'fixture@example.invalid',poster_confirmation_message_id:'provider',poster_confirmation_sent_at:when,poster_confirmation_status:'confirmed',poster_confirmation_responded_at:when};
 const {recordOrderIntent}=load('lib/siteTelegramIntent.ts');const key=await recordOrderIntent(db,{type:'reponse',commande:order,avant:null,maintenant:'confirmed'});
 assert.equal((await db`select payload from site_telegram_outbox where event_key=${key}`)[0].payload.method,'sendPhoto');
 let current=order,writes=0;const sender=load('lib/siteTelegramSender.ts',{'./db':{sql:db,getOrderById:async()=>current}});
 t.mock.method(globalThis,'fetch',async(url,opts)=>{if(url===art)return new Response(bytes,{headers:{'content-type':'image/png'}});const m=url.split('/').at(-1);let result;
 if(m==='getMe')result={id:bot,is_bot:true};else if(m==='getChat')result=chat;else {writes++;assert.equal(m,'sendPhoto');assert.equal(opts.body.get('protect_content'),'false');assert.equal(opts.body.get('message_thread_id'),String(topic));assert.deepEqual(Buffer.from(await opts.body.get('photo').arrayBuffer()),bytes);assert.match(opts.body.get('caption'),/Prêt à imprimer/);result={from:{id:bot,is_bot:true},chat,message_thread_id:topic,message_id:333,caption:opts.body.get('caption').replace(/<\/?b>/g,''),photo:[{file_id:'private-file'}]};}
 return Response.json({ok:true,result});});await sender.drainOne(key);await sender.drainOne(key);const [row]=await db`select * from site_telegram_outbox where event_key=${key}`;assert.equal(writes,1);assert.equal(row.receipt.method,'sendPhoto');assert.doesNotMatch(JSON.stringify(row),/Private Fixture|Fixture street|fixture-private-cap|fixture.png|private-file/);assert.match(row.dispatch_hash??'',/^[a-f0-9]{64}$/);assert.ok(row.dispatched_at);
});
test('a replayable operational source observes queue admission failure but still delivers Discord',async t=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';const calls=[];t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return new Response(null,{status:204})});
 const {alerteDiscord}=load('lib/discord.ts',{'./siteTelegramSender':{enqueue:async()=>{throw Error('db offline')},drainOne:async()=>assert.fail()}});
 await assert.rejects(alerteDiscord({eventKey:'refund:fixture',titre:'↩️ Remboursement',champs:[],couleur:1}),/not persisted/);assert.deepEqual(calls,['https://discord.invalid']);delete process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX;
});
test('operator reconciliation requires matching external receipt evidence and never makes an unknown send eligible',async t=>{
 const file=path.join(root,'ops/site-telegram/reconcile-accepted.sql');assert.ok(existsSync(file),'receipt reconciliation procedure shipped');
 const key='fixture:reconcile';const f=await fixture(t,key,()=>{throw Error('lost')});await f.drain();const [r]=await db`select dispatch_hash from site_telegram_outbox where event_key=${key}`;
 const args=['-X','-v','ON_ERROR_STOP=1','-U','chat_test','-h',runtime,'-p',String(db.options.port[0]),'-d','postgres'];
 const attempt=peer=>execFileSync('psql',[...args,...Object.entries({key,bot,chat:peer,topic,method:'sendMessage',message_id:981,digest:r.dispatch_hash,evidence:'synthetic-history-fixture'}).flatMap(([k,v])=>['-v',`${k}=${v}`]),'-f',file],{stdio:'pipe'});
 assert.throws(()=>attempt(1));assert.equal((await db`select state from site_telegram_outbox where event_key=${key}`)[0].state,'unknown');
 attempt(chat.id);const [row]=await db`select * from site_telegram_outbox where event_key=${key}`;assert.equal(row.state,'sent');assert.equal(row.receipt.message_id,981);assert.equal(row.reconciliation,'synthetic-history-fixture');assert.throws(()=>attempt(chat.id));
});
test('a previously queued new-order alert is cancelled without contacting Telegram', async t => {
 const key = 'paid:deadbeef-0000-4000-8000-000000000123';
 const {enqueue, drainOne} = load('lib/siteTelegramSender.ts', {'./db': {sql: db}});
 const requests = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected Telegram request'));
 await enqueue(key, {method: 'sendMessage', topic, text: 'Old order alert fixture'});
 assert.equal(await drainOne(key), true);
 const [row] = await db`select state, reason from site_telegram_outbox where event_key=${key}`;
 assert.deepEqual(row, {state: 'cancelled', reason: 'new_order_notification_removed'});
 assert.equal(requests.mock.callCount(), 0);
});
test('signed bounce persists with Svix claim even if a later analytics call fails; replay cannot produce another',async()=>{
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX='1';const secret=Buffer.from('synthetic');process.env.RESEND_WEBHOOK_SECRET='whsec_'+secret.toString('base64');
 await db`create table if not exists orders(id uuid primary key)`;await db`alter table orders add column if not exists customer_email text,add column if not exists created_at timestamptz default now()`;
 const conn=await db.reserve();try{await conn.unsafe(readFileSync(path.join(root,'migrations/2026-10-resend-webhook.sql'),'utf8'));}finally{conn.release()}
 const {POST}=load('app/api/resend/webhook/route.ts',{'@/lib/db':{sql:db,withFreshDatabaseClient:fn=>fn(db)},'@/lib/analyticsServeur':{mesureServeur:async()=>{throw Error('fixture')}},'@/lib/discord':{alerteDiscord:()=>assert.fail('should not reach transport')}});
 const id='fixture-svix',ts=Math.floor(Date.now()/1000),body=JSON.stringify({type:'email.bounced',data:{to:'nobody@example.invalid'}});const {createHmac}=await import('node:crypto');const sig=createHmac('sha256',secret).update(`${id}.${ts}.${body}`).digest('base64');const req=()=>new Request('https://site.invalid',{method:'POST',headers:{'svix-id':id,'svix-timestamp':String(ts),'svix-signature':'v1,'+sig},body});
 assert.equal((await POST(req())).status,503);assert.deepEqual(await (await POST(req())).json(),{ok:true,duplicate:true});const rows=await db`select payload from site_telegram_outbox where event_key=${'svix:'+id}`;assert.equal(rows.length,1);assert.equal(rows[0].payload.text,"📭 E-mail refusé : le client ne l'a pas reçu");
});
test('recovery has no attempt ceiling and accepts a definitive Telegram rejection inside a 200 envelope',async t=>{
 const key='fixture:long-outage',f=await fixture(t,key,n=>n===1?Response.json({ok:false,error_code:403}):Response.json({ok:true,result:{from:{is_bot:true,id:bot},chat,message_thread_id:topic,message_id:1111,text:'Fixture'}}));
 await db`update site_telegram_outbox set attempts=100000 where event_key=${key}`;await f.drain();assert.equal((await f.row()).state,'pending');await db`update site_telegram_outbox set due_at=now() where event_key=${key}`;await f.drain();const r=await f.row();assert.equal(r.state,'sent');assert.equal(Number(r.attempts),100002);
});

test('disabled sweep neither looks up the destination nor processes queued entries', async t => {
 process.env.SITE_TELEGRAM_DRAIN_SECRET = 'disabled-fixture';
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX = '1';
 const never = () => assert.fail('Disabled Telegram integration read the database or used the network');
 t.mock.method(globalThis, 'fetch', never);
 const sender = loadWithProductionFlag('lib/siteTelegramSender.ts', {'./db': {sql: never}});
 const cron = loadWithProductionFlag('app/api/cron/site-telegram/route.ts', {
  '@/lib/db': {sql: never}, '@/lib/siteTelegramSender': sender,
 });
 const request = new Request('https://site.invalid', {headers: {authorization: 'Bearer disabled-fixture'}});
 for (const handler of [cron.GET, cron.POST]) {
  const response = await handler(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).disabled, true);
 }
 assert.equal(await sender.drainOne('fixture:pending'), false);
 assert.equal(await sender.enrichOne(), false);
 await assert.rejects(sender.verifyDestination(), /désactivé/);
});
test('the live code saves photos and retouches without admitting any Telegram alert', async () => {
 process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX = '1';
 process.env.VERCEL = '1';
 process.env.DATABASE_URL = 'postgres://localhost/unused';
 const lib = loadWithProductionFlag('lib/db.ts', {
  postgres: () => db,
  './photoOwnership': {validatePhotoOwnership: async () => null},
  './retouches': {assurerSchemaRetouches: async () => {}},
 });
 const id = 'deadbeef-0000-4000-8000-000000000015';
 await db`insert into orders(id,paid_at,status) values(${id},now(),'PAID')`;
 const photos = await lib.enregistrerPhotosCommande(id, ['fixture-photo']);
 assert.equal(photos.changed, true);
 assert.equal(photos.telegramKey, undefined);
 await db`update orders set poster_confirmation_token='ret-disabled',poster_confirmation_email='fixture',customer_email='fixture',
  poster_confirmation_image_url='image',final_image_url='image',poster_confirmation_sent_at=now() where id=${id}`;
 const retouch = await lib.recordPosterConfirmationResponse('ret-disabled', 'changes_requested', 'Ajustement', [], null);
 assert.equal(retouch.changed, true);
 assert.equal((await db`select * from retouches where order_id=${id}`).length, 1);
 assert.equal((await db`select * from retouch_telegram_intents where order_ref=left(${id}::text, 8) and original_note='Ajustement'`).length, 0);
 assert.equal((await db`select * from site_telegram_outbox where event_key like ${'%' + id + '%'}`).length, 0);
});
