import assert from 'node:assert/strict';
import {test} from 'node:test';
import {load} from './upload-harness.mjs';
const {texteCommandeTelegram} = load('lib/notificationCommandeTelegram.ts');
const commande = { options: {style:'simpson', people:2, animals:1, printKey:'canvas', express:true, description:'private'}, total_price:'72.39', currency:'cad', detected_country:'FR', origine:{referent:'google.com', pub:{plateforme:'meta'}}, customer_email:'private@example.invalid' };
const format = (event, translate) => texteCommandeTelegram({commande,...event}, 'deadbeef', translate);
test('paid essentials: original amount, IP and first touch, no private fields or last click',async()=>{
  const text = await format({type:'paiement'});
  assert.match(text,/Express/i);assert.match(text,/72,39\s+CAD/);assert.match(text,/Simpson · 2 personnes · 1 animal · Toile 30×40 cm/);assert.match(text,/🇫🇷 France · 🔎 Google$/);
  for (const [referent, expected] of [['google.com','🔎 Google'],['chatgpt.com','🤖 ChatGPT']]) assert.equal((await format({type:'paiement',commande:{...commande,detected_country:'BE',origine:{referent}}})).split('\n').at(-1),`🇧🇪 Belgique · ${expected}`);assert.doesNotMatch(text,/seo|private|meta/i);
  const minimal = await format({type:'paiement', commande:{...commande,options:{people:1,printKey:'digital'},origine:null,detected_country:null}});
  assert.doesNotMatch(minimal,/Express|animal|30×40|Direct/i);assert.match(minimal,/Pays inconnu · Source inconnue$/);
});
test('first photo format reports the count, not the quality, origin or customer', async()=>{
  for (const [nombre,accord] of [[1,'1 photo reçue'],[3,'3 photos reçues']]) assert.equal(await format({type:'photos',nombre}),`📸 ${accord} · #deadbeef\nSimpson · 2 personnes · Toile 30×40 cm`);
});

const demande = (note, overrides={}) => ({type:'reponse',avant:null,maintenant:'changes_requested',commande:{...commande,poster_confirmation_note:note},...overrides});
test('retouch separates translated requests and explicit keep clauses, preserving inscriptions',async()=>{
  const texte = await format(demande('Write "Big LOVE!". Keep the dog.'), async s=>s.replace('Write','Écrire').replace('Keep the dog','Garder le chien'));
  assert.equal(texte,'✏️ Retouche · #deadbeef\n🎨 À changer : Écrire "Big LOVE!".\n🔒 À garder : Garder le chien.');
});
test('ambiguous request is not resolved and workshop preservation is not attributed to the customer',async()=>{
  const texte = await format(demande('Perhaps the other one?'), async()=> 'Peut-être l’autre ?');
  assert.match(texte,/Peut-être l’autre \?/);assert.match(texte,/À préciser/);assert.match(texte,/règle de retouche/);
});
test('modified response shows actual state, translated note, and warning only with stored supplier reference', async()=>{
  const e = demande('Keep the dog.',{avant:'confirmed'});
  for (const ref of [null, '  ', 'pas encore commandé', '12345678']) {
    const text = await format({...e,commande:{...e.commande, fournisseur_ref:ref}}, async()=> 'Garder le chien.');
    assert.match(text,/Portrait validé → Retouche demandée/);assert.match(text,/Garder le chien/);
    assert.equal(text.includes('imprimeur'),ref === '12345678');
  }
  assert.match(await format({...e,avant:'changes_requested'} ,async()=>null),/Retouche demandée → Retouche demandée/);
});
test('unavailable or damaged translation never fabricates content or sends original in its place',async()=>{
  for(const translate of [async()=>null,async()=>{throw Error('fixture');},async()=>'inscription traduite sans preuve']) {
    const text = await format(demande('Write "Keep THIS".'),translate);
    assert.match(text,/Traduction indisponible/);assert.doesNotMatch(text,/Write|sans preuve/);
  }
});

test('coordinated keep request goes under À garder, without splitting a quoted inscription',async()=>{
  const text = await format(demande('Change the sign to "Joy, et garder" but keep the hat.'),async s=>s.replace('Change the sign to','Changer le texte en').replace('but keep the hat.','mais garder le chapeau.'));
  assert.match(text,/À changer : Changer le texte en "Joy, et garder"\n🔒 À garder : garder le chapeau/);
});
test('private link or contact never enters translation, including in an inscription',async()=>{
  let calls=0;
  for (const note of ['Write "private@example.invalid"','Look at https://private.invalid/token']) {
    const text=await format(demande(note),async()=>{calls++;return 'invalide';});
    assert.match(text,/consulter la demande dans l’admin/); assert.doesNotMatch(text,/private/);
  }
  assert.equal(calls,0);
});

test('literal uppercase lettering is preserved even without quotation marks',async()=>{
  const text=await format(demande('Write HAPPY BIRTHDAY on the shirt.'),async s=>s.replace('Write','Écrire').replace('HAPPY BIRTHDAY','JOYEUX ANNIVERSAIRE').replace('on the shirt','sur le t-shirt'));
  assert.match(text,/Écrire HAPPY BIRTHDAY sur le t-shirt/);
});
test('explicit first-visit paid medium and unknown source are not mislabeled as direct or SEO',async()=>{
  const source = origine => format({type:'paiement',commande:{...commande,origine}});
  assert.match(await source({referent:'direct',utm_source:'google',utm_medium:'cpc'}),/Google \(publicité\)$/);
  assert.match(await source({referent:'direct',utm_source:'private-unknown'}),/Source inconnue$/);
});
