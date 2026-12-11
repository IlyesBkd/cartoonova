import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { load } from './upload-harness.mjs';

const chat = '5303154438';
const discord = 'https://discord.invalid/webhook';
const token = 'fixture-only';
const telegram = `https://api.telegram.org/bot${token}/sendMessage`;
const originalEnv = process.env, originalFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  process.env = { ...originalEnv, DISCORD_WEBHOOK_URL: discord, CARTOONOVA_NOTIFY_TELEGRAM_TOKEN: token, CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID: chat };
  process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX = '0';
  calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return new Response(null, {status: 204});
  };
});
afterEach(() => { process.env = originalEnv; globalThis.fetch = originalFetch; });
const { alerteDiscord } = load('lib/discord.ts', { './telegram': { TELEGRAM_ACTIF: true } });
const event = { titre: '📸 PHOTOS REÇUES — la commande peut partir en dessin', couleur: 1, champs: [
  {name: '📦 Numéro', value: 'deadbeef'}, {name:'Consigne', value:'Private Customer Name'},
] };
function mirror(text, commande = false, topic = 28206) {
  const deliveries = calls.filter(c => c.url === telegram);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(deliveries[0].body, {chat_id: chat, text, message_thread_id:topic, ...(commande ? {link_preview_options:{is_disabled:true}} : {})});
  assert.equal(deliveries[0].options.method, 'POST');
}

test('photo arrival keeps its Discord embed and mirrors the event and short order reference', async () => {
  await alerteDiscord(event);
  assert.deepEqual(calls.find(c => c.url === discord).body.embeds[0].fields, event.champs);
  mirror(event.titre + ' · #deadbeef');
});
const id = 'deadbeef-0000-4000-8000-000000000000';
test('all alerts go to Discord only with Telegram disabled, even with the old settings', async () => {
  const notification = event;
  const telegramCalls = [];
  const { alerteDiscord } = load('lib/discord.ts', {
    './siteTelegramSender': {
      enqueue: (...args) => telegramCalls.push(args),
      drainOne: (...args) => telegramCalls.push(args),
    },
  });
  for (const mode of ['0', '1']) {
    calls.length = 0;
    process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX = mode;
    await alerteDiscord(notification);
    assert.deepEqual(calls.map(call => call.url), [discord]);
    assert.equal(calls[0].body.embeds[0].title, notification.titre);
    assert.deepEqual(calls[0].body.embeds[0].fields, notification.champs);
    assert.deepEqual(telegramCalls, []);
  }
});
const post = body => new Request('https://site.invalid/', {method:'POST', body:JSON.stringify(body)});

test('poster response mirrors the reference, even with Discord disabled', async () => {
  delete process.env.DISCORD_WEBHOOK_URL;
  const order = { id, options:{style:'simpson', printKey:'canvas'}, poster_confirmation_responded_at:'2026-07-15T07:05:00Z' };
  const route = load('app/api/orders/confirm-poster/route.ts', {
    '@/lib/discord': { alerteDiscord },
    '@/lib/db': { getOrderByConfirmationToken: async () => order, recordPosterConfirmationResponse: async () => ({order, changed:true}) },
    '@/lib/clientOrderPolicy': { canRespondToPreview: () => true }, '@/lib/alerteServeur': {signalerPanne:async()=>{}},
    '@/lib/envoiEmail': {}, '@/lib/retouches': {}, '@/lib/photoOwnership': {}, '@/lib/storage': {},
  });
  const result = await route.POST(post({token:'private-preview-token', action:'confirm'}));
  assert.equal((await result.json()).changed, true);
  mirror('✅ Portrait validé · #deadbeef\n👤 Le client a confirmé son visuel à 09 h 05.\n🖼️ Simpson · Toile 30×40 cm', true, 28206);
  assert.equal(calls.length, 1);
});

test('review retains the existing Discord description but mirrors no author or review text', async () => {
  const route = load('app/api/reviews/route.ts', {
    '@/lib/discord': { alerteDiscord },
    '@/lib/rateLimit': {cleDepuisRequete: () => 'fixture'}, '@/lib/db': {}, '@/lib/recompenseAvis': {},
    '@/lib/reviewsDb': {deposerAvis: async () => ({statut:'en_attente'})}, '@/lib/adminAuth': {},
  });
  const texte = 'This private review is for testing.';
  const result = await route.POST(post({auteur:'Private Name', texte, note:2}));
  assert.equal((await result.json()).ok, true);
  const embed = calls.find(c => c.url === discord).body.embeds[0];
  assert.equal(embed.description, `Note : 2/5 (non verifie)\nAuteur : Private Name\n${texte}`);
  mirror('⭐ Avis a traiter');
});

test('SEO anomaly mirrors only its title, not downstream error details', async () => {
  process.env.CRON_SECRET = 'fixture';
  const route = load('app/api/cron/seo/route.ts', {
    '@/lib/discord': { alerteDiscord },
    '@/lib/site':{SITE_URL:'https://site.invalid'}, '@/lib/gsc':{lireIdentifiantsGsc:()=>false},
    '@/lib/merchant':{compteMerchant:()=>false}, '@/lib/blogDb':{getAllPublishedArticleRefs:async()=>[]},
    '@/lib/db':{}, '@/lib/contenuFiche':{}, '@/lib/seoState':{lireEtat:async()=>{throw Error('private diagnostic');}},
  });
  const capture = globalThis.fetch;
  globalThis.fetch = (url, options) => url.startsWith('https://site.invalid/') ? Promise.resolve(new Response('', {status:503})) : capture(url, options);
  const result = await route.GET(new Request('https://site.invalid/', {headers:{authorization:'Bearer fixture'}}));
  assert.equal(result.status, 200);
  assert.match(calls.find(c=>c.url===discord).body.embeds[0].description, /private diagnostic/);
  mirror('⚠️ Vigie Cartoonova', false, 28210);
});
test('known dynamic events get safe labels; unknown text and malformed references stay private', async () => {
  for (const [titre, topic, expected = titre] of [
    ['⚠️ Panne : private customer name', 28210, '⚠️ Panne serveur'],
    ['Veille des taches — 2 tache(s) en defaut', 28210, 'Veille des tâches : anomalie'],
    ['Veille des taches — tout tourne', 28210], ['✅ Vigie Cartoonova — hebdo', 28210],
    ['⏰ 3 RETOUCHE(S) SANS RÉPONSE DEPUIS PLUS DE 24 H', 28206, '⏰ Retouches sans réponse'],
    ['📸 PHOTOS REÇUES — la commande peut partir en dessin', 28206],
    ['⏳ COMMANDE BLOQUÉE — photos jamais envoyées', 28206], ['📋 À FAIRE SUR LES COMMANDES', 28206],
    ['🎁 BON CADEAU VENDU', 28206], ['🎁 BON OFFERT', 28206], ['⭐ Avis en attente de moderation', 28206],
    ['↩️ Remboursement', 28206], ['↩️ Remboursement partiel', 28206], ['🚨 PAIEMENT SANS COMMANDE', 28206],
    ['⚠️ CONTESTATION BANCAIRE — À TRAITER', 28206], ["📭 E-mail refusé : le client ne l'a pas reçu", 28206],
    ['🚫 E-mail signalé comme spam', 28206], ['⏳ E-mail retardé', 28206],
    ['✏️ Client demande une modification', 28206], ['🔄 Client a modifié sa réponse : portrait confirmé', 28206],
    ['⏰ private reminder', 28204, 'Notification Cartoonova'], ['Unknown private event', 28204, 'Notification Cartoonova'],
  ]) {
    calls.length = 0;
    await alerteDiscord({...event, titre, champs:[{name:'Commande',value:'Private Name'}]});
    mirror(expected, false, topic);
  }
});

test('disabled or incorrect private destination never affects Discord', async () => {
  for (const chatId of ['', '-5303154438', '5303154439', '@name', '5303154438 ']) {
    calls.length = 0;
    process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID = chatId;
    await alerteDiscord(event);
    assert.deepEqual(calls.map(c => c.url), [discord]);
  }
  process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID = chat;
  delete process.env.CARTOONOVA_NOTIFY_TELEGRAM_TOKEN;
  calls.length = 0;
  await alerteDiscord(event);
  assert.deepEqual(calls.map(c => c.url), [discord]);
});

test('a rejected Discord delivery does not abandon a pending Telegram send', async t => {
  t.mock.method(console, 'error', () => {});
  let delivered = false;
  globalThis.fetch = async url => {
    if (url === discord) throw new Error('fixture');
    await new Promise(resolve => setTimeout(resolve, 20));
    delivered = true;
    return Response.json({ok:true});
  };
  await alerteDiscord(event);
  assert.equal(delivered, true);
});

test('a stuck Telegram request aborts without leaking its URL or preventing Discord', {timeout:5000}, async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  let aborted = false, discordSent = false;
  // Keep the fixture alive even though AbortSignal.timeout itself is unref’d.
  const keepAlive = setInterval(() => {}, 500);
  try {
    globalThis.fetch = async (url, options) => {
      if (url === discord) { discordSent = true; return new Response(null, {status:204}); }
      await new Promise((_, reject) => options.signal.addEventListener('abort', () => {
        aborted = true; reject(new Error(url));
      }, {once:true}));
    };
    await alerteDiscord(event);
    assert.ok(aborted && discordSent);
    assert.deepEqual(warnings.mock.calls.map(c => c.arguments), [['[telegram] notification impossible']]);
  } finally { clearInterval(keepAlive); }
});
test('provider rejection leaves a successful review response and a content-free warning', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const capture = globalThis.fetch;
  globalThis.fetch = async (url, options) => url === telegram
    ? new Response('Private provider body', {status:403}) : capture(url, options);
  const route = load('app/api/reviews/route.ts', {
    '@/lib/discord': { alerteDiscord },
    '@/lib/rateLimit': {cleDepuisRequete: () => 'fixture'}, '@/lib/db': {}, '@/lib/recompenseAvis': {},
    '@/lib/reviewsDb': {deposerAvis: async () => ({statut:'en_attente'})}, '@/lib/adminAuth': {},
  });
  const result = await route.POST(post({auteur:'Private Name', texte:'A private review for the fixture.', note:5}));
  assert.equal((await result.json()).ok, true);
  assert.equal(calls[0].body.embeds[0].title, '⭐ Avis en attente de moderation');
  assert.deepEqual(warnings.mock.calls.map(c => c.arguments), [['[telegram] notification refusée', 403]]);
});
// The dedicated relay owns Telegram and translation, independent of the site outbox switch.
test('modified retouch sends the unchanged Discord embed but no inline Telegram or translation', async()=>{
  process.env.OPENAI_API_KEY='fixture-only';
  const before = { id, options:{style:'simpson', printKey:'canvas'}, poster_confirmation_status:'confirmed', poster_confirmation_responded_at:'2026-12-01T08:00:00Z' };
  const order = {...before, poster_confirmation_status:'changes_requested', poster_confirmation_responded_at:'2026-12-01T09:00:00Z',poster_confirmation_note:'Keep the dog.',fournisseur_ref:'12345678'};
  const route = load('app/api/orders/confirm-poster/route.ts', {
    '@/lib/discord': { alerteDiscord },
    '@/lib/db': {getOrderByConfirmationToken:async()=>before,recordPosterConfirmationResponse:async()=>({order,changed:true})},
    '@/lib/clientOrderPolicy':{canRespondToPreview:()=>true}, '@/lib/retouches':{nombreRetouches:async()=>2}, '@/lib/alerteServeur':{}, '@/lib/envoiEmail':{}, '@/lib/photoOwnership':{}, '@/lib/storage':{},
  });
  const capture = globalThis.fetch;
  const inputs=[];
  globalThis.fetch=async(url, options)=>{
    if(url===discord || url===telegram) return capture(url,options);
    assert.equal(url,'https://api.openai.com/v1/chat/completions');
    inputs.push(JSON.parse(options.body).messages.at(-1));
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({fr:'Garder le chien.'})}}]});
  };
  const act=()=>route.POST(post({token:'private-preview-token',action:'changes',note:'Keep the dog.',previousRespondedAt:before.poster_confirmation_responded_at}));
  process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID='-12345';
  assert.equal((await act()).status,200);assert.deepEqual(inputs,[]);assert.deepEqual(calls.map(c=>c.url),[discord]);
  process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID=chat;calls.length=0;
  for (const mode of ['0','1']) {
    process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX=mode;calls.length=0;
    assert.equal((await act()).status,200);assert.deepEqual(inputs,[]);assert.deepEqual(calls.map(c=>c.url),[discord]);
    const {timestamp,...embed}=calls[0].body.embeds[0];assert.ok(timestamp);assert.deepEqual(embed,{title:'🔄 Client a modifié sa réponse : modification demandée',color:15844367,fields:[{name:'📦 Numéro',value:'deadbeef',inline:true},{name:'Photos jointes',value:'0',inline:true},{name:'Demande',value:'2',inline:true}],footer:{text:'Cartoonova • Validation avant impression'}});
  }
  delete process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX;
  assert.doesNotMatch(JSON.stringify(calls.find(c=>c.url===discord).body),/Keep the dog|Garder le chien|private-preview-token/);
});
