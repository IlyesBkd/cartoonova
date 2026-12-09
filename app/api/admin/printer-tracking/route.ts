import {NextRequest} from 'next/server';
import {isDeepStrictEqual as equal} from 'node:util';
import type postgres from 'postgres';
import {refuserSiPasAdmin} from '@/lib/adminAuth';
import {withFreshDatabaseClient} from '@/lib/db';

const version='printer-append-v1';
const openBotVersion='printer-append-v2';
const fields='id fournisseur_ref customer_name customer_email customer_address options langue status statut_force paid_at poster_confirmation_status suivi_url suivi_transporteur shipping_details expedie_le expedition_email_envoye_le last_outbound_message_id'.split(' ');
const scope='supplier_group_no_parcel_product_mapping';
const link=(n:string)=>'https://t.17track.net/fr#nums='+n;
const valid=(n:unknown):n is string=>typeof n==='string' && /^[A-Z0-9]{8,40}$/.test(n) && /[0-9]/.test(n) && !/^\d{8}$/.test(n);
const trackingNumber=(n:unknown):n is string=>typeof n==='string' && /^[A-Za-z0-9]{6,40}$/.test(n) && /[0-9]/.test(n);
const wantsV2=(req:Request)=>new URL(req.url).searchParams.get('version')==='2';
const primaryPrefix=link('');
class Conflict extends Error {}
function guard(v:unknown):asserts v {if(!v)throw new Conflict();}
function split(raw:string){return /^\d{8}(?:\s*\/\s*\d{8})*$/.test(raw)?raw.split(/\s*\/\s*/):[];}
export async function GET(req:NextRequest){return await refuserSiPasAdmin(req) || Response.json({version:wantsV2(req)?openBotVersion:version},{headers:{'Cache-Control':'no-store'}});}
export async function PATCH(req:NextRequest){
 const denied=await refuserSiPasAdmin(req);if(denied)return denied;
 const v2=wantsV2(req);
 const numberIsValid=v2?trackingNumber:valid;
 const body=await req.json().catch(()=>null);
 if(!body || Object.keys(body).sort().join(',')!==(v2?'carriers,expected,numbers,supplierRef':'expected,numbers,supplierRef') || typeof body.supplierRef!=='string' || !/^\d{8}$/.test(body.supplierRef) || !Array.isArray(body.numbers) || !body.numbers.length || body.numbers.length>30 || !body.numbers.every(numberIsValid) || new Set(body.numbers.map((n:string)=>n.toUpperCase())).size!==body.numbers.length || !Array.isArray(body.expected) || !body.expected.length || body.expected.length>30)return Response.json({error:'invalid'},{status:400});
 const numbers:string[]=body.numbers,ref:string=body.supplierRef;
 const carriers:Record<string,string> = v2?body.carriers:{};
 if (!carriers || typeof carriers!=='object' || Array.isArray(carriers) || Object.entries(carriers).some(([n,c])=>!numbers.includes(n) || typeof c!=='string' || c!==c.trim() || !/^[\p{L}\p{N} .&+()-]{1,60}$/u.test(c)))return Response.json({error:'invalid'},{status:400});
 try{
  await withFreshDatabaseClient(db=>db.begin(async tx=>{
   // Excludes phantom membership and outside-parcel writers including older admin routes.
   // NOWAIT; no external I/O or provider calls under this short transaction.
   await tx`SET LOCAL statement_timeout='2500ms'`;
   await tx`LOCK TABLE orders IN EXCLUSIVE MODE NOWAIT`;
   const rows=await tx`SELECT * FROM orders WHERE strpos(fournisseur_ref,${ref})>0 ORDER BY id`;
   const ids=rows.map(o=>o.id),raw=rows[0]?.fournisseur_ref??'',refs=split(raw);
   guard(refs.includes(ref) && new Set(refs).size===refs.length && rows.length===body.expected.length);
   guard(!numbers.some(n=>refs.includes(n)));
   const outside=await tx`SELECT 1 FROM orders o WHERE NOT(o.id=ANY(${ids}::uuid[])) AND (
     EXISTS(SELECT 1 FROM unnest(${refs}::text[]) r WHERE strpos(o.fournisseur_ref,r)>0) OR
     EXISTS(SELECT 1 FROM unnest(${numbers}::text[]) n WHERE strpos(upper(o.suivi_url),upper(n))>0 OR strpos(upper(o.shipping_details::text),upper(n))>0)) LIMIT 1`;
   guard(!outside.length);
   const effects=await tx`SELECT supplier_ref,details,status,email_id FROM order_shipping_effects WHERE supplier_ref=ANY(${refs}::text[]) OR details->'orderIds' ?| ${ids}::text[] OR EXISTS(SELECT 1 FROM jsonb_array_elements(details->'tracking') p WHERE upper(p->>'number')=ANY(${numbers.map(n=>n.toUpperCase())}::text[]))`;
   if(!v2)guard(!effects.length);
   for(const [i,o] of rows.entries()){
    const snap=JSON.parse(JSON.stringify(Object.fromEntries(fields.map(k=>[k,o[k]??null]))));
    guard(equal(snap,body.expected[i]) && o.fournisseur_ref===raw && !/^(b04b885f|e742b4db)/.test(o.id) && o.status==='PAID' && o.paid_at && !o.statut_force && o.poster_confirmation_status==='confirmed' && (v2 || (!o.expedie_le && !o.expedition_email_envoye_le)) && ['posterSimple','canvas','framed'].includes(o.options?.printKey));
    guard(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.customer_email) && ['customer_name','customer_address','customer_email'].every(k=>o[k] && o[k]===rows[0][k]) && o.langue===rows[0].langue && ['city','country','postalCode','addressLine2'].every(k=>o.options[k]===rows[0].options[k]) && ['city','country','postalCode'].every(k=>o.options[k]));
    guard(equal(o.shipping_details,rows[0].shipping_details) && o.suivi_url===rows[0].suivi_url && o.suivi_transporteur===rows[0].suivi_transporteur);
   }
   const old=rows[0].shipping_details;
   type Track={number:string;url:string;carrier:string|null};
   const tracking:Track[]=old?.tracking??[];
   const sources:Record<string,string>=Object.create(null);
   if(old){
    guard(old.scope===scope && old.supplierRef===raw && equal(old.orderIds,ids) && Array.isArray(tracking) && tracking.length && tracking.every(t=>numberIsValid(t.number) && t.url===link(t.number) && (t.carrier===null||typeof t.carrier==='string')) && new Set(tracking.map(t=>t.number.toUpperCase())).size===tracking.length && rows[0].suivi_url===tracking[0].url && rows[0].suivi_transporteur===tracking[0].carrier);
    if(refs.length>1){guard(old.parcelRefs && equal(Object.keys(old.parcelRefs).sort(),tracking.map(t=>t.number).sort()));for(const t of tracking){guard(refs.includes(old.parcelRefs[t.number]));sources[t.number]=old.parcelRefs[t.number];}}
   }else if(v2 && rows[0].suivi_url){
    const url:string=rows[0].suivi_url;
    const number=url.slice(primaryPrefix.length);
    guard(ids.length===1 && refs.length===1 && url.startsWith(primaryPrefix) && trackingNumber(number) && !refs.includes(number));
    tracking.push({number,url,carrier:rows[0].suivi_transporteur});
   }else guard(!rows[0].suivi_url && !rows[0].suivi_transporteur);
   if(v2){
    guard(ids.length===1 || old);
    // A completed customer notification can coexist with later parcels. Keep its
    // original snapshot and receipt intact. An in-flight or uncertain one still fences writes.
    guard(effects.every(e=>e.status==='sent' && e.email_id && refs.includes(e.supplier_ref) &&
     equal(e.details?.orderIds,ids) && Array.isArray(e.details?.tracking) && e.details.tracking.length &&
     e.details.tracking.every((t:Track)=>tracking.some(current=>equal(current,t))) &&
     rows.every(o=>o.expedie_le && o.expedition_email_envoye_le)));
   }
   const previousCount=tracking.length;
   for(const n of numbers){
    const existing=tracking.find(t=>t.number.toUpperCase()===n.toUpperCase());
    if(existing){guard(existing.number===n && (refs.length===1 || sources[n]===ref));continue;}
    tracking.push({number:n,url:link(n),carrier:carriers[n]??null});sources[n]=ref;
   }
   guard(tracking.length<=30);
   if(tracking.length===previousCount)return;
   const details={...old,supplierRef:raw,orderIds:ids,scope,tracking,...(refs.length>1?{parcelRefs:sources}:{})};
   if(v2)await tx`UPDATE orders SET shipping_details=${tx.json(details as postgres.JSONValue)},suivi_url=${tracking[0].url},suivi_transporteur=${tracking[0].carrier} WHERE id=ANY(${ids}::uuid[])`;
   else await tx`UPDATE orders SET shipping_details=${tx.json(details as postgres.JSONValue)},suivi_url=${tracking[0].url} WHERE id=ANY(${ids}::uuid[])`;
  }));return Response.json({ok:true,version:v2?openBotVersion:version});
 }catch(e){const conflict=e instanceof Conflict || (e as {code?:string})?.code==='55P03';return Response.json({error:conflict?'conflict':'unavailable'},{status:conflict?409:503});}
}
