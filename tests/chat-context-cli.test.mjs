// Fresh-process CLI harness. Every provider and PostgreSQL call is intercepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const script=new URL('../scripts/chat-telegram-worker.mjs',import.meta.url).pathname;
test('disabled CLI stays inert; isolated worker sends once and edits stored id on restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'chat-context-cli-'));
 try {
  const fixture=join(dir,'state.json'),cache=join(dir,'cache.sqlite'),ledger=join(dir,'ledger.sqlite');
  writeFileSync(fixture,JSON.stringify({state:'pending',attempts:0,payloads:[],queries:[]}));
  const mock=join(dir,'postgres.mjs');
  writeFileSync(mock,`
import {readFileSync,writeFileSync} from 'node:fs';
const path=process.env.FIXTURE;
export default function postgres(url){
 if(url!=='fixture://no-network')throw Error('Real DB forbidden');
 const sql=async(strings,...values)=>{
  const q=strings.join('?');const s=JSON.parse(readFileSync(path));s.queries.push(q);let result;
  if(q.startsWith('WITH candidate')){if(s.state==='pending'){s.state='processing';s.attempts++;s.token=values[1];result=[{id:1,support_message_id:42,email:'synthetic@example.invalid',body:'Hello | source complete 😀'}];}else result=[];}
  else if(q.includes('SELECT count(*)::int AS n'))result=[{n:s.state==='pending'?1:0}];
  else if(q.includes("SET status='processing'")){if(s.state==='pending'){s.state='processing';s.attempts++;s.token=values[0];result=[{id:1,support_message_id:42}];}else result=[];}
  else if(q.includes('FROM support_messages'))result=[{id:42,email:'synthetic@example.invalid',body:'Hello | source complete 😀'}];
  else if(q.includes('SET LOCAL'))result=[];
  else if(q.includes('FROM orders'))result=[];
  else if(q.includes("SET status='sent'")){if(s.token!==values[1])throw Error('Lost fence');s.state='sent';result=[{id:1}];}
  else if(q.includes('SELECT status FROM chat_telegram_notifications'))result=[{status:s.state}];
  else if(q.includes('FILTER'))result=[{pending:s.state==='pending'?1:0,processing:s.state==='processing'?1:0,staleProcessing:0}];
  else throw Error('Unexpected SQL');
  writeFileSync(path,JSON.stringify(s));return result;
 };
 sql.begin=async(mode,fn)=>{if(mode!=='isolation level repeatable read read only')throw Error('Unsafe context');return fn(sql);};
 sql.end=async()=>{};return sql;
}
`);
  const loader=join(dir,'loader.mjs');
  writeFileSync(loader,`
export async function resolve(specifier,context,next){
 if(specifier==='postgres')return {url:${JSON.stringify(pathToFileURL(mock).href)},shortCircuit:true};
 if(specifier.endsWith('/ops/support-context-v1/inference.mjs'))return {url:'data:text/javascript,export async function runInference(){return JSON.stringify({language:"en",messageFR:"Bonjour",draftClient:"Brouillon synthétique",draftFR:"Version française"})}',shortCircuit:true};
 return next(specifier,context);
}
`);
  const preload=join(dir,'preload.mjs');
  writeFileSync(preload,`
import {readFileSync,writeFileSync} from 'node:fs';
globalThis.fetch=async(url,options)=>{
 if(!['sendMessage','editMessageText'].some(m=>url==='https://api.telegram.org/botfake/'+m))throw Error('Unexpected destination');
 const path=process.env.FIXTURE,s=JSON.parse(readFileSync(path));
 s.payloads.push(JSON.parse(options.body));writeFileSync(path,JSON.stringify(s));
 return {ok:true,json:async()=>({ok:true,result:{message_id:101}})};
};
`);
  const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,FIXTURE:fixture,
   CARTOONOVA_TRANSLATION_DB:cache,CHAT_NOTIFY_TRANSLATION_STATE:ledger,CHAT_NOTIFY_DATABASE_URL:'fixture://no-network',
   CHAT_NOTIFY_TELEGRAM_TOKEN:'fake',CHAT_NOTIFY_TELEGRAM_CHAT_ID:'5303154438',CHAT_NOTIFY_TELEGRAM_CONFIRMED_CHAT_ID:'5303154438'};
  const run=entry=>spawnSync(process.execPath,['--experimental-loader',loader,'--import',new URL('./support-detail-runtime-hook.mjs',import.meta.url).href,'--import',preload,entry,'--send'],{env,encoding:'utf8',timeout:15000});
  const initial=readFileSync(fixture,'utf8');
  const disabled=run(script);
  assert.equal(disabled.status,0,disabled.stderr);
  assert.equal(disabled.stdout,'');
  assert.equal(readFileSync(fixture,'utf8'),initial);
  const harness=join(dir,'worker.mjs');
  writeFileSync(harness,`import {main} from ${JSON.stringify(pathToFileURL(script).href)}; await main({fetchImpl:globalThis.fetch});`);
  const tick=(expectedStatus=0)=>{
   const r=run(harness);
   assert.equal(r.status,expectedStatus,r.stderr);return JSON.parse(r.stdout);
  };
  env.TELEGRAM_RECEIVE_ONLY='1';
  assert.equal(tick().sent,1);
  let s=JSON.parse(readFileSync(fixture));assert.equal(s.attempts,1);assert.equal(s.payloads.length,1);
  assert.match(s.payloads[0].text,/Traduction en attente/);assert.doesNotMatch(s.payloads[0].text,/Hello \| source complete/);
  env.TELEGRAM_RECEIVE_ONLY='0';
  assert.equal(tick().enrichment.edited,1);
  s=JSON.parse(readFileSync(fixture));assert.equal(s.payloads.length,2);assert.equal(s.payloads[1].message_id,101);assert.match(s.payloads[1].text,/Version française/);
  assert.equal(tick().enrichment.edited,0);
  s=JSON.parse(readFileSync(fixture));assert.equal(s.payloads.length,2);assert.equal(s.attempts,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
