import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {load} from './upload-harness.mjs';

// Synthetic artwork and mocked transports only. Never contact Telegram or a customer.
const image = await sharp({create:{width:16,height:20,channels:3,background:'red'}}).png().toBuffer();
const chat = '5303154438', bot = 123456789, origin = 'https://fixture.public.blob.vercel-storage.com';
const artwork = `${origin}/final/accepted.png`, when = '2026-01-01T00:00:00Z';
const order = {id:'deadbeef-0000-4000-8000-000000000001',status:'PAID',paid_at:when,
  customer_email:'synthetic@example.invalid',customer_name:'Test & Exemple',customer_address:'Rue fictive',
  options:{printKey:'framed',postalCode:'00000',city:'Ville Test',country:'France',phone:'XX XX',addressLine2:'Bât. A'},
  detected_country:'US',photo_urls:['source-private'],final_image_url:artwork,poster_confirmation_image_url:artwork,
  poster_confirmation_token:'fixture',poster_confirmation_email:'synthetic@example.invalid',poster_confirmation_message_id:'provider',poster_confirmation_sent_at:when,
  poster_confirmation_status:'confirmed',poster_confirmation_responded_at:when};
async function simulate(t,{row=order,latest=row,changed=true,override={},env={},action='confirm',picture=image,mime='image/png',legacyTelegram=true}={}) {
  const original=process.env;
  process.env={...original,CARTOONOVA_NOTIFY_TELEGRAM_TOKEN:'fixture',CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID:chat,
    CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID:String(bot),DISCORD_WEBHOOK_URL:'https://discord.invalid',FINAL_IMAGE_STORAGE_ORIGIN:origin,...env};
  const calls=[];
  const mock=t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const method=url===artwork?'artwork':url==='https://discord.invalid'?'discord':url.split('/').pop();
    calls.push({method,body:opts.body});
    if(method==='artwork')return new Response(picture,{headers:{'content-type':mime}});
    const privateChat={type:'private',id:Number(chat)};
    const result={getMe:{is_bot:true,id:bot},getChat:privateChat,sendPhoto:{chat:privateChat,message_thread_id:28206,message_id:1,photo:[{}]},discord:{},sendMessage:{},...override};
    assert.ok(Object.hasOwn(result,method));return Response.json({ok:true,result:result[method]});
  });
  let reads=0;
  const legacyFlag = { './telegram': { TELEGRAM_ACTIF: true } };
  const route=load('app/api/orders/confirm-poster/route.ts',{
    ...(legacyTelegram ? {
      '@/lib/discord': load('lib/discord.ts', legacyFlag),
      '@/lib/ficheImpression': load('lib/ficheImpression.ts', legacyFlag),
    } : {}),
    '@/lib/db':{getOrderByConfirmationToken:async()=>++reads===1?row:latest,recordPosterConfirmationResponse:async()=>({order:row,changed})},
    '@/lib/alerteServeur':{signalerPanne:async()=>{}},'@/lib/envoiEmail':{envoyerEmail:async()=>({data:{}})},'@/lib/retouches':{nombreRetouches:async()=>1},'@/lib/photoOwnership':{},'@/lib/storage':{},
  });
  try {const res=await route.POST(new Request('https://example.invalid/',{method:'POST',body:JSON.stringify({token:'fixture',action})}));
    assert.equal(res.status,200);return calls;
  } finally {mock.mock.restore();process.env=original;}
}
test('winning client approval sends one verified private photo instead of a text mirror',async t=>{
 const calls=await simulate(t);
 assert.deepEqual(calls.filter(c=>c.method!=='discord').map(c=>c.method),['getMe','getChat','artwork','sendPhoto']);
 const form=calls.find(c=>c.method==='sendPhoto').body;
 assert.equal(form.get('chat_id'),chat);assert.equal(form.get('message_thread_id'),'28206');
 assert.equal(form.get('caption'),'<b>🖨️ Prêt à imprimer</b>\n30 × 40 cm · Portrait encadré · Cadre chêne\n\n📦 <b>Test &amp; Exemple</b>\nRue fictive\nBât. A\n00000 Ville Test, France\n📞 XX XX');
 assert.deepEqual(Buffer.from(await form.get('photo').arrayBuffer()),image);
 assert.equal(form.get('parse_mode'),'HTML');assert.equal(form.get('protect_content'),'false');
 const discord=calls.filter(c=>c.method==='discord');assert.equal(discord.length,1);
 assert.doesNotMatch(discord[0].body,/Exemple|fictive|Ville Test|XX XX|accepted|source-private|synthetic/);
});

for(const [label, scenario] of Object.entries({
 'wrong bot':{override:{getMe:{id:bot+1,is_bot:true}}},'not a bot':{override:{getMe:{id:bot,is_bot:false}}},
 'group':{override:{getChat:{id:Number(chat),type:'supergroup'}}},'other private user':{override:{getChat:{id:1,type:'private'}}},
 'unpinned bot':{env:{CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID:''}},'wrong configured chat':{env:{CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID:'123'}},
})) test(`${label}: no photo, address or artwork request; Discord still runs`,async t=>{
 const calls=await simulate(t,scenario);assert.ok(calls.some(c=>c.method==='discord'));
 assert.ok(calls.every(c=>['getMe','getChat','discord'].includes(c.method)));
});
for(const [label,patch] of Object.entries({digital:{options:{printKey:'digital'}},unknown:{options:{}},
 printed:{fournisseur_ref:'1234'},tracking:{suivi_url:'synthetic-tracking'},completed:{status:'completed'},refunded:{statut_force:'rembourse'}}))
 test(`${label}: existing text mirror, no print card`,async t=>{
  assert.deepEqual((await simulate(t,{row:{...order,...patch}})).map(c=>c.method).sort(),['discord','sendMessage']);
 });
test('lost approval race produces neither notification',async t=>assert.deepEqual(await simulate(t,{changed:false}),[]));
test('revision leaves Telegram to the dedicated relay',async t=>{
 const row={...order,poster_confirmation_status:'changes_requested'};
 assert.deepEqual((await simulate(t,{row,action:'changes'})).map(c=>c.method).sort(),['discord']);
});
for(const [label,latest] of Object.entries({withdrawn:null,printed:{...order,fournisseur_ref:'1234'},
 'new artwork':{...order,poster_confirmation_image_url:'other'},'new response':{...order,poster_confirmation_responded_at:'2026-02-01'},
 'revision':{...order,poster_confirmation_status:'changes_requested'}})) test(`${label} during download prevents the photo`,async t=>{
 const calls=await simulate(t,{latest});assert.ok(calls.some(c=>c.method==='artwork'));assert.ok(!calls.some(c=>c.method==='sendPhoto'));
});
test('latest shipping data, country code expanded, no inferred country or phone',async t=>{
 const latest={...order,customer_name:'<Fictif>',options:{...order.options,printKey:'canvas',country:'FR',phone:null}};
 const form=(await simulate(t,{latest})).find(c=>c.method==='sendPhoto').body;
 assert.match(form.get('caption'),/Toile · Prête à accrocher/);assert.match(form.get('caption'),/&lt;Fictif&gt;/);
 assert.match(form.get('caption'),/Ville Test, France\n📞 Téléphone manquant$/);
});

for (const [label,width,height,mime] of [['WebP',30,40,'image/webp'],['oversized dimensions',9950,540,'image/png']])
 test(`${label}: send a photo of the complete accepted artwork without cropping`,async t=>{
  const picture=await sharp({create:{width,height,channels:3,background:'blue'}}).toFormat(mime.split('/')[1]).toBuffer();
  const file=(await simulate(t,{picture,mime})).find(c=>c.method==='sendPhoto').body.get('photo');
  assert.equal(file.type,'image/jpeg');const meta=await sharp(Buffer.from(await file.arrayBuffer())).metadata();
  assert.ok(meta.width+meta.height<=10000);assert.ok(Math.abs(meta.width/meta.height-width/height)<0.05);
 });
test('unavailable approved artwork does not send a placeholder or fall back to source photos',async t=>{
 const calls=await simulate(t,{picture:Buffer.from('invalid')});
 assert.ok(calls.some(c=>c.method==='discord'));assert.ok(!calls.some(c=>['sendMessage','sendPhoto'].includes(c.method)));
});
test('unconfirmed provider receipt never causes a second send or fails the customer response',async t=>{
 const warnings=t.mock.method(console,'warn',()=>{});
 const calls=await simulate(t,{override:{sendPhoto:null}});
 assert.deepEqual(warnings.mock.calls.map(c=>c.arguments),[['[telegram] fiche impression non confirmée']]);
 assert.deepEqual(calls.filter(c=>['sendPhoto','sendMessage'].includes(c.method)).map(c=>c.method),['sendPhoto']);
});

test('with Telegram retired, approval posts Discord without accessing artwork or the bot', async t => {
 const calls = await simulate(t, {legacyTelegram: false});
 assert.deepEqual(calls.map(call => call.method), ['discord']);
});
