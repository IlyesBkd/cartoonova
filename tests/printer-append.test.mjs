import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {database} from './order-delivery-harness.mjs';
let pg,route,id; const ref='12345678', composite=ref+' / 23456789';
const fields='id fournisseur_ref customer_name customer_email customer_address options langue status statut_force paid_at poster_confirmation_status suivi_url suivi_transporteur shipping_details expedie_le expedition_email_envoye_le last_outbound_message_id'.split(' ');
const read=async()=>JSON.parse(JSON.stringify((await pg.db`SELECT * FROM orders WHERE id=${id}`)[0]));
const payload=async(num,ref0=ref)=>{const o=await read();return {supplierRef:ref0,numbers:[num],expected:[Object.fromEntries(fields.map(k=>[k,o[k]??null]))]};};
const call=body=>route.PATCH(new Request('http://localhost/api/admin/printer-tracking',{method:'PATCH',body:JSON.stringify(body)}));
const callOpenBot=(body,carriers={})=>route.PATCH(new Request('http://localhost/api/admin/printer-tracking?version=2',{method:'PATCH',body:JSON.stringify({...body,carriers})}));
before(async()=>{pg=await database();await pg.db`ALTER TABLE orders ADD customer_address text, ADD statut_force text`;id=randomUUID();await pg.db`INSERT INTO orders(id,fournisseur_ref,customer_name,customer_email,customer_address,options,langue,status,paid_at,poster_confirmation_status) VALUES(${id},${composite},'Fictif','ops@example.invalid','1 rue Fictive','{"printKey":"canvas","country":"FR","postalCode":"00000","city":"Ville"}','fr','PAID',now(),'confirmed')`;route=pg.load('app/api/admin/printer-tracking/route.ts',{'@/lib/adminAuth':{refuserSiPasAdmin:async()=>null}});});
after(async()=>pg?.close());
test('composite refs: competing appends cannot overwrite; fresh append keeps primary, existing links and milestones',async()=>{const a=await payload('0000000001'),b=await payload('TEST000002','23456789');const result=await Promise.all([call(a),call(b)]);assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);const first=await read(),n=first.shipping_details.tracking[0].number;const next=n===a.numbers[0]?b:a;assert.equal((await call(await payload(next.numbers[0],next.supplierRef))).status,200);const o=await read();assert.deepEqual(o.shipping_details.tracking.map(t=>t.number),[n,next.numbers[0]]);assert.equal(o.suivi_url,first.suivi_url);assert.equal(o.fournisseur_ref,composite);for(const k of ['statut_force','expedie_le','expedition_email_envoye_le','last_outbound_message_id'])assert.equal(o[k],null);assert.equal(o.status,'PAID');const stale=await payload('TEST000003');await pg.db`UPDATE orders SET customer_address='Changed' WHERE id=${id}`;assert.equal((await call(stale)).status,409);});
test('same ref attached while an operator holds the order: no wait, no mutation',async()=>{
 const b=await payload('LOCK00001');await pg.db.begin(async tx=>{await tx`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;assert.equal((await call(b)).status,409);});
 const outsider=randomUUID();await pg.db`INSERT INTO orders(id,fournisseur_ref) VALUES(${outsider},'23456789')`;try{assert.equal((await call(b)).status,409);}finally{await pg.db`DELETE FROM orders WHERE id=${outsider}`;}
});
test('prior customer notification intent fences append even when projection looks eligible',async()=>{
 const b=await payload('HOLD00001');await pg.db`INSERT INTO order_shipping_effects(supplier_ref,fingerprint,details,status) VALUES('23456789','fixture',${pg.db.json({orderIds:[id],tracking:[]})},'uncertain')`;try{assert.equal((await call(b)).status,409);}finally{await pg.db`DELETE FROM order_shipping_effects WHERE supplier_ref='23456789'`;}
});
test('caller cannot mix a status or send instruction into the append contract',async()=>{
 const b=await payload('HOLD00002');assert.equal((await call({...b,notify:true})).status,400);assert.equal((await call({...b,status:'shipped'})).status,400);const before=await read();await pg.db`UPDATE orders SET expedie_le=now() WHERE id=${id}`;assert.equal((await call(await payload('HOLD00002'))).status,409);const after=await read();assert.deepEqual(after.shipping_details,before.shipping_details);
});
test('OpenBot adds a parcel after notification and preserves the original customer receipt',async()=>{
 const before=await read();
 const effect={orderIds:[id],tracking:before.shipping_details.tracking};
 await pg.db`UPDATE orders SET expedie_le=now(),expedition_email_envoye_le=now(),last_outbound_message_id='test-sent' WHERE id=${id}`;
 await pg.db`INSERT INTO order_shipping_effects(supplier_ref,fingerprint,details,status,email_id) VALUES(${ref},'fixture',${pg.db.json(effect)},'sent','test-sent')`;
 try{
  const shipped=await read(), extra='0076543a';
  const reply=await callOpenBot(await payload(extra),{[extra]:'DHL Express'});
  assert.equal(reply.status,200);
  assert.deepEqual(await reply.json(),{ok:true,version:'printer-append-v2'});
  const after=await read();
  assert.deepEqual(after.shipping_details.tracking,[...effect.tracking,{number:extra,url:`https://t.17track.net/fr#nums=${extra}`,carrier:'DHL Express'}]);
  for(const key of ['suivi_url','suivi_transporteur','expedie_le','expedition_email_envoye_le','last_outbound_message_id','fournisseur_ref'])assert.equal(after[key],shipped[key]);
  const [saved]=await pg.db`SELECT status,email_id,details FROM order_shipping_effects WHERE supplier_ref=${ref}`;
  assert.deepEqual(saved,{status:'sent',email_id:'test-sent',details:effect});
  assert.equal((await callOpenBot(await payload(extra))).status,200);
  await pg.db`UPDATE order_shipping_effects SET status='uncertain' WHERE supplier_ref=${ref}`;
  assert.equal((await callOpenBot(await payload('TEST000093'))).status,409);
  assert.equal((await callOpenBot(await payload(ref))).status,409);
  assert.deepEqual(await read(),after);
 }finally{await pg.db`DELETE FROM order_shipping_effects WHERE supplier_ref=${ref}`;}
});
