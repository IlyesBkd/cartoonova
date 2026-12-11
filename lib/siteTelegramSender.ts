import { texteCommandeTelegram,type EvenementCommande } from "./notificationCommandeTelegram";
import { insertIntent } from "./siteTelegramIntent";
import { createHash, randomUUID } from "node:crypto";
import { TELEGRAM_ACTIF } from "./telegram";
import { preparePrint, printVersion } from "./ficheImpression";
import { sql,getOrderById } from "./db";

const BOT = 9189334753, CHAT = 5303154438;
export type TextIntent = {method:"sendMessage"; topic:number; text:string; detail?:{orderId:string;version:string;avant:Extract<EvenementCommande,{type:"reponse"}>["avant"];maintenant:"confirmed"|"changes_requested"}};
export type Intent = TextIntent | {method:"sendPhoto";topic:28206;orderId:string;version:string};
export async function enqueue(key:string, payload:Intent) {
  if (!TELEGRAM_ACTIF) return;
  await insertIntent(sql,key,payload);
}
async function api(token:string, method:string, body:FormData | Record<string,unknown>) {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.timeout(method==="sendPhoto"?10000:3000), ...(body instanceof FormData ? {body} : {headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})});
}
function definitiveRefusal(res:Response,data:{ok?:boolean;error_code?:number}) {
  const code=data?.error_code;
  return data?.ok===false && typeof code==='number' && Number.isInteger(code) && code>=400 && code<500 && (res.ok || res.status===code);
}
export async function verifyDestination() {
  if (!TELEGRAM_ACTIF) throw Error("Telegram désactivé");
  const token=process.env.CARTOONOVA_NOTIFY_TELEGRAM_TOKEN;
  if(!token || process.env.CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID!==String(BOT) || process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID!==String(CHAT)) throw Error("config");
  for(const method of ["getMe","getChat"]) {
    const res=await api(token,method,method==="getMe"?{}:{chat_id:CHAT});
    const data=await res.json(), r=data.result;
    if(!res.ok || data.ok!==true || (method==="getMe" ? r?.is_bot!==true || r.id!==BOT : r?.type!=="private" || r.id!==CHAT)) throw Error("identity");
  }
  return token;
}
export async function drainOne(key:string|null=null) {
  if (!TELEGRAM_ACTIF) return false;
  const fence=randomUUID();
  await sql`UPDATE site_telegram_outbox SET state='unknown', reason='expired_dispatch',updated_at=now()
    WHERE state='sending' AND due_at<=now()`;
  const [job]=await sql`WITH candidate AS (
    SELECT event_key FROM site_telegram_outbox WHERE state IN ('pending','preparing') AND due_at<=now()
      AND (${key}::text IS NULL OR event_key=${key}) ORDER BY due_at,event_key FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE site_telegram_outbox o SET state='preparing',attempts=attempts+1,fence=${fence}::uuid,
      updated_at=now(),due_at=now()+interval '2 minutes' FROM candidate c WHERE o.event_key=c.event_key RETURNING o.*`;
  if(!job) return false;
  const intent=job.payload as Intent;
  let state='pending',reason='preflight',receipt=null;
  try {
    if (job.event_key.startsWith('paid:')) {
      state = 'cancelled';
      reason = 'new_order_notification_removed';
      throw Error(reason);
    }
    if(![28204,28206,28210].includes(intent.topic)) throw Error("topic");
    const token=await verifyDestination();
    let body:FormData | Record<string,unknown>;
    if(intent.method==='sendPhoto' && intent.topic===28206){
      const reload=()=>getOrderById(intent.orderId);
      const order=await reload();
      const form=order && printVersion(order)===intent.version && await preparePrint(order,reload,String(CHAT),intent.topic);
      if(!form){state='cancelled';reason='stale_print';throw Error('stale');}
      body=form;
    }else if(intent.method==='sendMessage' && intent.text){
      body={chat_id:CHAT,message_thread_id:intent.topic,text:intent.text,link_preview_options:{is_disabled:true}};
    }else throw Error('intent');
    // Telegram returns the visible caption without HTML markup. Digest that exact text for reconciliation.
    const visible=body instanceof FormData ? String(body.get('caption')).replace(/<\/?b>/g,'').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&') : String(body.text);
    const digest=createHash('sha256').update(visible).digest('hex');
    // Write-ahead ambiguity barrier. Never take over an expired dispatch.
    const claim=await sql`UPDATE site_telegram_outbox SET state='sending',dispatched_at=now(),dispatch_hash=${digest},due_at=now()+interval '2 minutes',updated_at=now()
      WHERE event_key=${job.event_key} AND state='preparing' AND fence=${fence}::uuid RETURNING event_key`;
    if(!claim.length) return true;
    state='unknown';reason='dispatch_unconfirmed';
    const res=await api(token,intent.method,body).catch((error:unknown)=>{
      // Only connection establishment failures prove that no HTTP request reached Telegram.
      const code=(error as {cause?:{code?:string}})?.cause?.code;
      if(code && ['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT','ENETUNREACH','EHOSTUNREACH'].includes(code)){
        state='pending';reason='connection_not_established';
      }
      throw error;
    });
    const data=await res.json(), r=data.result;
    if(definitiveRefusal(res,data)) {
      state='pending';reason=`refused_${data.error_code}`;
    } else if(res.ok && data.ok===true && r?.from?.is_bot===true && r.from.id===BOT && r.chat?.type==='private' && r.chat.id===CHAT &&
      r.message_thread_id===intent.topic && Number.isSafeInteger(r.message_id) && r.message_id>0 && (intent.method==="sendMessage" ? r.text===intent.text : Array.isArray(r.photo) && r.photo.length && r.caption===visible && !r.has_protected_content)) {
      state='sent';reason='accepted';receipt={bot_id:BOT,chat_id:CHAT,topic_id:intent.topic,message_id:r.message_id,method:intent.method};
    }
  } catch { /* No exception text: a transport error can include a token or an address. */ }
  await sql`UPDATE site_telegram_outbox SET state=${state},reason=${reason},receipt=${receipt?JSON.stringify(receipt):null}::text::jsonb,
    enrichment=CASE WHEN ${state}='sent' AND payload ? 'detail' THEN 'pending' ELSE NULL END,
    due_at=CASE WHEN ${state}='sent' THEN now() ELSE now()+interval '10 minutes' END,updated_at=now(),fence=null WHERE event_key=${job.event_key} AND fence=${fence}::uuid
    AND state IN ('sending','preparing','unknown')`;
  if(state==='unknown') console.error('[site-telegram] dispatch requires reconciliation');
  return true;
}
/** Optional private enrichment. Never send a new message; use only the exact accepted receipt. */
export async function enrichOne(){
  if (!TELEGRAM_ACTIF) return false;
  const fence=randomUUID();
  await sql`UPDATE site_telegram_outbox SET enrichment='unknown' WHERE enrichment='editing' AND due_at<=now()`;
  const [job]=await sql`WITH candidate AS (SELECT event_key FROM site_telegram_outbox WHERE state='sent'
    AND enrichment IN ('pending','preparing') AND due_at<=now() ORDER BY due_at FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE site_telegram_outbox o SET enrichment='preparing',fence=${fence}::uuid,due_at=now()+interval '2 minutes'
    FROM candidate c WHERE o.event_key=c.event_key RETURNING o.*`;
  if(!job)return false;
  let outcome='pending';
  try{
    const intent=job.payload as TextIntent, detail=intent.detail!, receipt=job.receipt;
    if(receipt.bot_id!==BOT || receipt.chat_id!==CHAT || receipt.topic_id!==28206 || receipt.method!=='sendMessage' || !Number.isSafeInteger(receipt.message_id))throw Error('receipt');
    const order=await getOrderById(detail.orderId);
    if(!order || printVersion(order)!==detail.version){outcome='stale';throw Error('stale');}
    const text=await texteCommandeTelegram({type:'reponse',commande:order,avant:detail.avant,maintenant:detail.maintenant},order.id.slice(0,8));
    if(text===intent.text || text.includes('Traduction indisponible'))throw Error('translation');
    const token=await verifyDestination();
    const claim=await sql`UPDATE site_telegram_outbox SET enrichment='editing',due_at=now()+interval '2 minutes'
      WHERE event_key=${job.event_key} AND fence=${fence}::uuid AND enrichment='preparing' RETURNING event_key`;
    if(!claim.length)return true;
    outcome='unknown';
    const res=await api(token,'editMessageText',{chat_id:CHAT,message_id:receipt.message_id,text,link_preview_options:{is_disabled:true}});
    const data=await res.json(), r=data.result;
    if(definitiveRefusal(res,data))outcome='pending';
    else if(res.ok && data.ok===true && r?.from?.id===BOT && r.from.is_bot===true && r.chat?.id===CHAT && r.chat.type==='private' &&
      r.message_thread_id===28206 && r.message_id===receipt.message_id && r.text===text)outcome='edited';
  }catch{ /* Keep the original accepted alert, including if no translation is available. */ }
  await sql`UPDATE site_telegram_outbox SET enrichment=${outcome},due_at=now()+interval '10 minutes',updated_at=now(),fence=null
    WHERE event_key=${job.event_key} AND fence=${fence}::uuid`;
  return true;
}
