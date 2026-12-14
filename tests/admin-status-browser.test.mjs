import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
test('admin combines SAV, tracking and Resend without triggering order or support writes',async()=>{
 const root=process.cwd();
 const bundle=await build({absWorkingDir:root,bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',stdin:{resolveDir:root,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Admin from './app/[locale]/admin/page';createRoot(document.getElementById('root')).render(<Admin/>);`}});
 const browser=await chromium.launch({headless:true});const page=await browser.newPage();page.setDefaultTimeout(3500);
 const errors=[],writes=[];page.on('pageerror',e=>errors.push(e.message));
 const date='2025-01-02',pic='https://admin.invalid/art.png';
 const orders=['11111111','22222222','33333333','44444444'].map((id,i)=>({id:id+'-0000-4000-8000-123456789012',created_at:'2025-01-01',paid_at:'2025-01-01',status:'PAID',currency:'EUR',total_price:25,customer_email:`test${i}@example.invalid`,options:{style:'simpson',printKey:i===0?'canvas':'digital'},photo_urls:[pic],final_image_url:i===1?null:pic}));
 Object.assign(orders[0],{fournisseur_ref:'12345678',cout_note:'Lumaprints · canvas'});
 const pair={...orders[3].options,extraDecor:true};
 const second_image_url='https://admin.invalid/second.png';
 for(const [prefix,fields] of [['55555555',{options:pair}],['66666666',{second_image_url}],['77777777',{options:pair,second_image_url}]]){
  orders.push({...orders[3],id:prefix+orders[3].id.slice(8),customer_email:`${prefix}@example.invalid`,...fields});
 }
 const row=i=>page.getByRole('row').filter({hasText:orders[i].id.slice(0,8)});
 let complete=true;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());if(req.method()!=='GET' && url.pathname!=='/api/traductions')writes.push(url.pathname);
  if(url.origin!=='https://admin.invalid')return route.abort();
  switch(url.pathname){
   case '/':return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
   case '/api/admin/auth':return route.fulfill({status:204});
   case '/api/orders':return route.fulfill({json:orders});
   case '/api/support/messages':return route.fulfill({json:[{order_id:orders[0].id,from_email:orders[0].customer_email,body_text:'Where is my package?',received_at:date,replies:[]}]});
   case '/api/support/outbox':return route.fulfill({json:[{order_id:orders[1].id,to_email:orders[1].customer_email,sent_at:date,provider_id:'accepted',body_text:'Attached is the preview of your Cartoonova portrait.',attachments:[{name:'art.png'}]}]});
   case '/api/orders/delivery-evidence':return route.fulfill({json:{complete,evidence:{[orders[2].id]:{state:'delivered',at:date,portrait:pic}}}});
   default:return route.fulfill({json:[]});
  }
 });
 try {
  await page.goto('https://admin.invalid/');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await row(0).waitFor();await row(2).getByText('Terminée').waitFor();
  assert.match(await row(0).innerText(),/Commandée chez l’imprimeur/);assert.match(await row(0).innerText(),/SAV/);
  assert.match(await row(1).innerText(),/Attente du client/);assert.match(await row(3).innerText(),/Portrait à vérifier/);
  await row(2).click();await page.getByText(/Livraison confirmée par Resend/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Envoyer au client',exact:true}).count(),0);
  await row(0).click();await page.getByText(/Lumaprints/).first().waitFor();assert.equal(await page.getByText('À commander :').count(),0);
  orders[0].suivi_url='https://admin.invalid/parcel';complete=false;
  await page.getByRole('button',{name:/Actualiser/}).first().click();await row(0).getByText('Suivi à vérifier').waitFor();
  await row(3).getByText('Envoi à vérifier').waitFor();
  await row(3).click();await page.getByText(/Historique de livraison incomplet/).first().waitFor();
  assert.equal(await page.getByRole('button',{name:'Envoyer au client',exact:true}).count(),0);
  // Incomplete delivery evidence applies only to single digital portraits.
  for(const i of [4,5,6])assert.match(await row(i).innerText(),/Portrait à vérifier/);
  await row(4).click();await page.getByText('Enregistrez la paire avant l’envoi.').waitFor();
  await row(5).click();await page.getByRole('button',{name:'Remplacer',exact:true}).waitFor();
  await row(6).click();await page.getByRole('button',{name:'Envoyer les deux portraits'}).waitFor();
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 }catch(e){assert.deepEqual(errors,[]);throw e;}finally{await browser.close();}
});
