import {test} from 'node:test';
import assert from 'node:assert/strict';
import {load} from './upload-harness.mjs';
const engine=load('lib/statutCommande.ts');
const {statutCommande:status}=engine;
const base={id:'12345678-0000-4000-8000-000000000000',customer_email:'test@example.invalid',paid_at:'2025-01-01',status:'PAID',options:{printKey:'digital'},photo_urls:['source']};
const ready={...base,final_image_url:'art'};
const preview={...ready,options:{printKey:'canvas'},poster_confirmation_sent_at:'2025-01-02',poster_confirmation_message_id:'ok',poster_confirmation_token:'token',poster_confirmation_image_url:'art',poster_confirmation_email:base.customer_email};
const approved={...preview,poster_confirmation_status:'confirmed',poster_confirmation_responded_at:'2025-01-03'};
const ordered={...approved,fournisseur_ref:'12345678'};
const date='2025-01-04';
test('a supplier reference replaces the print task without declaring shipment',()=>{
 assert.equal(status(approved),'a_imprimer');
 assert.equal(status(ordered),'commandee');
 assert.equal(status({...ordered,suivi_url:'tracking'}),'suivi');
 assert.equal(status({...ordered,shipping_details:{tracking:[{number:'ABC123'}]}}),'suivi');
 assert.equal(status({...ordered,expedie_le:date}),'shipped');
 assert.equal(status({...ordered,statut_force:'rembourse'}),'rembourse');
});
test('separate messages from production; do not erase pending retouches',()=>{
 const mail={messageNonLuLe:date};
 assert.equal(status(ordered,mail),'commandee');
 assert.equal(status({...ordered,retouches:[{supportChannel:'email',demandeeLe:'2025-01-03'}]},mail),'retouche');
 assert.equal(status({...ready,final_image_sent_at:date},mail),'completed');
});
test('stored art is not new; exact delivery vs stale or ambiguous evidence',()=>{
 const proof={state:'delivered',at:date,portrait:'art'};
 assert.equal(status(base),'new');
 assert.equal(status(ready),'a_verifier');
 assert.equal(status(ready,{livraison:proof}),'completed');
 assert.equal(status(ready,{livraison:{...proof,state:'review'}}),'verification_envoi');
 assert.notEqual(status(ready,{livraison:{...proof,portrait:'other'}}),'completed');
 assert.notEqual(status(ready,{livraison:{...proof,at:'2024-01-01'}}),'completed');
 assert.equal(status({...ready,final_image_scheduled_at:date}),'envoi_programme');
 assert.equal(status({...ready,options:preview.options}),'a_verifier');
 assert.equal(status({...ready,photo_urls:[],final_image_sent_at:date}),'completed');
 assert.equal(status({...base,photo_urls:[]}),'photos');
 assert.equal(status({...base,paid_at:null,status:'PENDING'}),'non_payee');
});
const mail={order_id:base.id,to_email:base.customer_email,sent_at:date,provider_id:'accepted',body_text:'Attached is the preview of your Cartoonova portrait for order #12345678.',attachments:[{name:'art.png'}]};
test('a sent SAV preview is neither a new drawing nor a final delivery',()=>{
 assert.equal(status(base,{apercuSav:date}),'attente_client');
 assert.equal(engine.apercuSupport(base,[mail]),date);
 for(const invalid of [{order_id:'different'},{to_email:'other'},{attachments:[]},{provider_id:null},{sent_at:'2024-01-01'},{body_text:'Your invoice'},{body_text:'No preview available'}]){
  assert.equal(engine.apercuSupport(base,[{...mail,...invalid}]),undefined);
 }
 assert.equal(status({...ready,final_image_sent_at:date},{apercuSav:date}),'completed');
 assert.equal(status({...preview,poster_confirmation_status:'changes_requested',poster_confirmation_responded_at:date},{apercuSav:date}),'retouche');
});
test('a courtesy is not a request, even with a signature and quoted mail',()=>{
 const msg={body_text:'Love it! Thank you!\nTest User\n\nOn Sat, Test wrote:\n> Previous',from_email:'testuser@example.invalid',received_at:date};
 assert.equal(engine.savEnAttente(msg),false);
 assert.equal(engine.savEnAttente({...msg,body_text:'Thank you!! :-)'}),false);
 assert.equal(engine.savEnAttente({...msg,body_text:'Merci !\n> citation\nPouvez-vous refaire la photo ?'}),true);
 assert.equal(engine.savEnAttente({...msg,body_text:'Merci beaucoup !'}),false);
 for(const text of ['Merci mais pouvez-vous changer les yeux ?', 'Merci !\nChanger les yeux', 'Thanks!\n> old\nPlease help', 'Where is my order?']) assert.equal(engine.savEnAttente({...msg,body_text:text}),true);
 for(const change of [{category:'spam'},{category:'notification'},{read_at:date},{replies:[{}]}]) assert.equal(engine.savEnAttente({...msg,body_text:'Help',...change}),false);
});
