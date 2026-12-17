import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {database} from './order-delivery-harness.mjs';

async function fixture(t){
  const pg=await database(); t.after(()=>pg.close()); await pg.migrate();
  const db=pg.db;
  await db.unsafe(readFileSync(new URL('../migrations/20261124_customer_history.sql',import.meta.url),'utf8'));
  await db`ALTER TABLE orders ADD COLUMN IF NOT EXISTS second_image_url text, ADD COLUMN IF NOT EXISTS statut_force text`;
  await db`CREATE TABLE IF NOT EXISTS retouches(order_id uuid)`;
  const id=randomUUID(), mid=randomUUID(), recipient='reader@example.invalid';
  const url=`vps://private/final/${id}/${id}.png`;
  const {deliveryContentHash,deliveryVersion}=pg.load('lib/orderDelivery.ts');
  const h={mode:'initial',recipient,portraitUrl:url,contentHash:deliveryContentHash(Buffer.from('fixture'))};
  const options={printKey:'digital'}, langue='fr', country='FR';
  const ver=deliveryVersion(h.contentHash,recipient,{options,langue,detected_country:country});
  const key=`delivery/${id}/final_image/${ver}`;
  await db`INSERT INTO orders(id,status,paid_at,customer_email,options,langue,detected_country,final_image_url) VALUES(${id},'PAID',now()-interval '2 days',${recipient},${db.json(options)},${langue},${country},${url})`;
  await db`INSERT INTO order_delivery_effects(order_id,kind,version,status,artifacts,updated_at) VALUES(${id},'final_image',${ver},'sending',${db.json({deliveryHistory:h})},now()-interval '21 minutes')`;
  const proof=async pid=>db`INSERT INTO customer_history_events(customer_email,kind,status,details,attempt_id,provider_id,sent_at) VALUES(${recipient},'email','sent',${db.json({idempotencyKey:key})},${randomUUID()},${pid},now()-interval '20 minutes')`;
  const lib=pg.load('lib/recoverFinal.ts');
  const msg={id:mid,subject:'Ton portrait Cartoonova est arrivé !',last_event:'delivered',to:[recipient],created_at:new Date(Date.now()-1200000).toISOString(),html:`<strong>#${id.slice(0,8)}</strong><a href="https://www.cartoonova.com/api/storage/email?ref=${encodeURIComponent(url)}">HD</a><a href="https://www.cartoonova.com/bonus/sample">bonus</a>`};
  const calls=[];const provider={reply:msg};
  t.mock.method(globalThis,'fetch',async (url,params)=>{calls.push([url,params.method]);return Response.json(provider.reply)});
  const recover=async()=> (await lib.recoverFinal('fixture')).repaired;
  return {db,id,mid,proof,msg,calls,provider,recover};
}

for(const [field,value] of [['options',{printKey:'digital',calendrier:true}],['langue','en'],['detected_country','BE']]){
  test(`interruption après envoi : refuser si ${field} a changé`,async t=>{
    const {db,id,mid,proof,recover,calls}=await fixture(t);
    await proof(mid);
    await db`UPDATE orders SET ${db(field)}=${field==='options'?db.json(value):value} WHERE id=${id}`;
    assert.equal(await recover(),0);
    assert.equal(calls.length,0);
  });
}

test('interruption après envoi : rapprocher uniquement le message exact, sans nouvel envoi', async t=>{
  const {db,id,mid,proof,msg,calls,provider,recover}=await fixture(t);
  assert.equal(await recover(),0);assert.equal(calls.length,0);
  await proof(mid);
  for(const change of [{last_event:'bounced'},{to:['other@example.invalid']},{html:'missing'},{id:randomUUID()},{html:msg.html.replace('ref=','ref=wrong')}]){
    provider.reply={...msg,...change};assert.equal(await recover(),0);
  }
  provider.reply=msg;
  await db`INSERT INTO retouches(order_id) VALUES(${id})`;
  assert.equal(await recover(),0,'retouche ouverte : exclure la commande');
  await db`DELETE FROM retouches WHERE order_id=${id}`;
  await db`UPDATE orders SET final_image_scheduled_at=now()+interval '1 day' WHERE id=${id}`;
  assert.equal(await recover(),0,'ne pas effacer une nouvelle programmation');
  await db`UPDATE orders SET final_image_scheduled_at=NULL WHERE id=${id}`;
  await db.begin(async tx=>{await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`delivery:${id}:final_image`},0))`;assert.equal(await recover(),0)});
  const result=await Promise.all([recover(),recover()]);assert.equal(result[0]+result[1],1);
  assert.equal(await recover(),0);
  assert.ok(calls.length>0 && calls.every(([url,method])=>url===`https://api.resend.com/emails/${mid}` && method==='GET'));
  const [r]=await db`SELECT e.status,e.email_id,o.final_image_sent_at=h.sent_at AS ok FROM order_delivery_effects e JOIN orders o ON o.id=e.order_id JOIN customer_history_events h ON h.provider_id=e.email_id WHERE e.order_id=${id}`;
  assert.deepEqual({...r},{status:'sent',email_id:mid,ok:true});
});
