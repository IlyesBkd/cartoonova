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
  calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return new Response(null, {status: 204});
  };
});
afterEach(() => { process.env = originalEnv; globalThis.fetch = originalFetch; });
const { alerteDiscord } = load('lib/discord.ts');
const event = { titre: '🎉 NOUVELLE COMMANDE REÇUE !', couleur: 1, champs: [
  {name: '📦 Numéro', value: 'deadbeef'}, {name:'Consigne', value:'Private Customer Name'},
] };
function mirror(text) {
  const deliveries = calls.filter(c => c.url === telegram);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(deliveries[0].body, {chat_id: chat, text});
  assert.equal(deliveries[0].options.method, 'POST');
}

test('new order keeps its Discord embed and mirrors only the event and short order reference', async () => {
  await alerteDiscord(event);
  assert.deepEqual(calls.find(c => c.url === discord).body.embeds[0].fields, event.champs);
  mirror(event.titre + ' · #deadbeef');
});
const id = 'deadbeef-0000-4000-8000-000000000000';
const post = body => new Request('https://site.invalid/', {method:'POST', body:JSON.stringify(body)});

test('poster response mirrors the reference, even with Discord disabled', async () => {
  delete process.env.DISCORD_WEBHOOK_URL;
  const order = { id, options:{}, poster_confirmation_responded_at:null };
  const route = load('app/api/orders/confirm-poster/route.ts', {
    '@/lib/db': { getOrderByConfirmationToken: async () => order, recordPosterConfirmationResponse: async () => ({order, changed:true}) },
    '@/lib/clientOrderPolicy': { canRespondToPreview: () => true }, '@/lib/alerteServeur': {signalerPanne:async()=>{}},
    '@/lib/envoiEmail': {}, '@/lib/retouches': {}, '@/lib/photoOwnership': {}, '@/lib/storage': {},
  });
  const result = await route.POST(post({token:'private-preview-token', action:'confirm'}));
  assert.equal((await result.json()).changed, true);
  mirror('✅ Client a confirmé son portrait ! · #deadbeef');
  assert.equal(calls.length, 1);
});

test('review retains the existing Discord description but mirrors no author or review text', async () => {
  const route = load('app/api/reviews/route.ts', {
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
    '@/lib/site':{SITE_URL:'https://site.invalid'}, '@/lib/gsc':{lireIdentifiantsGsc:()=>false},
    '@/lib/merchant':{compteMerchant:()=>false}, '@/lib/blogDb':{getAllPublishedArticleRefs:async()=>[]},
    '@/lib/db':{}, '@/lib/contenuFiche':{}, '@/lib/seoState':{lireEtat:async()=>{throw Error('private diagnostic');}},
  });
  const capture = globalThis.fetch;
  globalThis.fetch = (url, options) => url.startsWith('https://site.invalid/') ? Promise.resolve(new Response('', {status:503})) : capture(url, options);
  const result = await route.GET(new Request('https://site.invalid/', {headers:{authorization:'Bearer fixture'}}));
  assert.equal(result.status, 200);
  assert.match(calls.find(c=>c.url===discord).body.embeds[0].description, /private diagnostic/);
  mirror('⚠️ Vigie Cartoonova');
});
test('known dynamic events get safe labels; unknown text and malformed references stay private', async () => {
  for (const [titre, expected] of [
    ['⚠️ Panne : private customer name', '⚠️ Panne serveur'],
    ['⏰ 3 RETOUCHE(S) SANS RÉPONSE DEPUIS PLUS DE 24 H', '⏰ Retouches sans réponse'],
    ['⚡ EXPRESS 24H — 🎉 NOUVELLE COMMANDE REÇUE !', '⚡ EXPRESS 24H — 🎉 NOUVELLE COMMANDE REÇUE !'],
    ['📸 PHOTOS REÇUES — la commande peut partir en dessin', '📸 PHOTOS REÇUES — la commande peut partir en dessin'],
    ['Unknown private event', 'Notification Cartoonova'],
  ]) {
    calls.length = 0;
    await alerteDiscord({...event, titre, champs:[{name:'Commande',value:'Private Name'}]});
    mirror(expected);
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
    '@/lib/rateLimit': {cleDepuisRequete: () => 'fixture'}, '@/lib/db': {}, '@/lib/recompenseAvis': {},
    '@/lib/reviewsDb': {deposerAvis: async () => ({statut:'en_attente'})}, '@/lib/adminAuth': {},
  });
  const result = await route.POST(post({auteur:'Private Name', texte:'A private review for the fixture.', note:5}));
  assert.equal((await result.json()).ok, true);
  assert.equal(calls[0].body.embeds[0].title, '⭐ Avis en attente de moderation');
  assert.deepEqual(warnings.mock.calls.map(c => c.arguments), [['[telegram] notification refusée', 403]]);
});
