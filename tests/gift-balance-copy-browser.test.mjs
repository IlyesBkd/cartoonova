import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createTranslator} from 'next-intl';

const root = path.resolve(import.meta.dirname, '..');
const locales = ['fr','en','de','es','it','nl','pl','pt','sv','da'];
const messages = Object.fromEntries(locales.map(locale => [locale, JSON.parse(readFileSync(path.join(root,`messages/${locale}.json`),'utf8'))]));
const amounts = {EUR:[20,40,60], GBP:[20,35,50], USD:[20,45,65]};
const css = ['node_modules/tailwindcss/preflight.css','app/toonjaune.css','app/toonjaune-app.css','app/styles/pages.css'].map(file=>readFileSync(path.join(root,file),'utf8')).join('\n');
const stubs = {
  '@stripe/stripe-js': 'export const loadStripe=()=>null',
  '@stripe/react-stripe-js': 'export const Elements=({children})=>children;export const PaymentElement=()=>null;export const useElements=()=>null;export const useStripe=()=>null',
  '@/lib/analytics': 'export const mesure=()=>{};export const contexte=()=>{};export const accepterMesure=()=>{};export const refuserMesure=()=>{}',
  '@/components/JsonLd': 'export default ()=>null',
  '@/lib/seo': 'export const metadataPageLegale=()=>({});export const urlAbsolue=()=>"https://gift.invalid/cgv"',
  '@/lib/donneesStructurees': 'export const pageWeb=()=>({});export const filAriane=()=>({})',
  'next/link': 'export default props=><a {...props}/>',
  'next-intl/server': `import {createTranslator} from 'next-intl';export const setRequestLocale=()=>{};export const getTranslations=async({namespace}={})=>createTranslator({locale:window.locale,messages:window.messages,namespace})`,
};
const bundle = await build({absWorkingDir:root,bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY':'"pk_test_unused"'},
  stdin:{resolveDir:root,loader:'tsx',contents:`import React from 'react';import {renderToString} from 'react-dom/server';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';import CurrencyProvider,{useCurrency} from './components/CurrencyProvider';import Gift from './app/[locale]/bon-cadeau/BonCadeauClient';import CGV from './app/[locale]/cgv/page';
function Controls(){const c=useCurrency();window.changeCurrency=c.setCurrency;return <output id="ready">{c.pret?c.currency:'waiting'}</output>}
(async()=>{window.beforeHydration=renderToString(<NextIntlClientProvider locale={window.locale} messages={window.messages}><CurrencyProvider locale={window.locale}><Gift/></CurrencyProvider></NextIntlClientProvider>);const legal=await CGV({params:Promise.resolve({locale:window.locale})});createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={window.locale} messages={window.messages}><CurrencyProvider locale={window.locale}><Controls/><Gift/><div id="legal">{legal}</div></CurrencyProvider></NextIntlClientProvider>)})();`},
  plugins:[{name:'neutralized-io',setup(b){b.onResolve({filter:/./},a=>Object.hasOwn(stubs,a.path)?{path:a.path,namespace:'stubs'}:undefined);b.onLoad({filter:/./,namespace:'stubs'},a=>({contents:stubs[a.path],loader:'jsx',resolveDir:root}));}}],
});

test('CRO-07: gift purchase shows native prices and expiry, CGV explains the minimum in ten languages × EUR/GBP/USD',async t=>{
 const browser=await chromium.launch({headless:true});
 try{
 for(const locale of locales) for(const currency of ['EUR','GBP','USD']) await t.test(`${locale}/${currency}`,async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(2000);const errors=[];const unexpected=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin==='https://gift.invalid'&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
   if(url.origin==='https://gift.invalid'&&/^\/polices\/[a-z0-9-]+\.woff2?$/.test(url.pathname))return route.fulfill({body:readFileSync(path.join(root,'public',url.pathname))});
   unexpected.push(route.request().url());return route.abort();
  });
  try{
   await page.goto('https://gift.invalid/');
   await page.evaluate(({locale,currency,messages})=>{window.locale=locale;window.currency=currency;window.messages=messages;document.cookie=`cartoonova_currency=${currency};path=/`;window.fetch=()=>{throw Error('transaction/network forbidden')};},{locale,currency,messages:messages[locale]});
   await page.addScriptTag({content:bundle.outputFiles[0].text});
   await page.addStyleTag({content:css});
   await page.evaluate(()=>document.fonts.ready);
   await page.waitForFunction(c=>document.querySelector('#ready')?.textContent===c,currency);
   // Static HTML labels the reference prices in EUR but cannot start a purchase.
   const initial=await page.evaluate(()=>{
    const doc=new DOMParser().parseFromString(window.beforeHydration,'text/html');
    return [...doc.querySelectorAll('.bon-achat__carte button')].map(b=>({disabled:b.disabled,text:b.textContent}));
   });
   const prices=code=>amounts[code].map(n=>`${new Intl.NumberFormat(locale,{style:'currency',currency:code,maximumFractionDigits:0}).format(n)} (${code})`);
   const t=createTranslator({locale,messages:messages[locale],namespace:'bonCadeau',onError:e=>{throw e}});
   const eur=prices('EUR');
   assert.deepEqual(initial,[...eur,t('continuer',{prix:eur[1]})].map(text=>({disabled:true,text})));
   const buttons=page.locator('.bon-achat__montants button');
   const next=page.locator('.bon-achat__carte > button');
   const conditions=page.locator('.bon-achat__conditions');
   async function checkSelection(code,index){
    const labels=prices(code);
    assert.deepEqual(await buttons.allTextContents(),labels);
    assert.equal(await page.locator('.bon-achat__montants [aria-pressed="true"]').textContent(),labels[index]);
    assert.equal(await next.textContent(),t('continuer',{prix:labels[index]}));
    assert.equal(await next.isEnabled(),true);
    // The illustrative example is catalogue copy, no longer part of the purchase UI.
    const gift=amounts[code][index];
    const text=t('exemple',{achat:`${gift} ${code}`,commande:`${gift} ${code}`,utilise:`${gift-1} ${code}`,paiement:`1 ${code}`,reste:`1 ${code}`});
    for(const value of [`${gift} ${code}`,`${gift-1} ${code}`,`1 ${code}`])assert.ok(text.includes(value));
    assert.match(text,/12/);
   }
   await checkSelection(currency,1);
   assert.equal(await conditions.innerText(),t('conditions'));
   assert.match(await conditions.innerText(),/12/);
   const legal=await page.locator('#legal section').filter({has:page.locator('h2', {hasText:'9 bis'})}).innerText();
   assert.ok(legal.includes(t('conditions')));
   for(const code of ['EUR','GBP','USD','CAD','AUD','PLN','SEK','DKK','CHF'])assert.ok(legal.includes(`1 ${code}`),'CGV must explain explicit native minimum');
   assert.match(legal,/12/);
   // Scope layout checks to the gift page and amended CGV article, not unrelated legal headings.
   const overflow=await page.evaluate(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);const found=[];while(w.nextNode()){const parent=w.currentNode.parentElement;const article=parent.closest('#legal section');if(!parent.closest('.bon-achat')&&!article?.querySelector('h2')?.textContent.includes('9 bis'))continue;const r=document.createRange();r.selectNodeContents(w.currentNode);if(r.getBoundingClientRect().right>innerWidth+1)found.push({text:w.currentNode.textContent.slice(0,120),right:r.getBoundingClientRect().right})}return found});
   assert.deepEqual(overflow,[],'gift copy and CGV gift article must fit on mobile');
   const other=currency==='USD'?'GBP':'USD';
   await page.evaluate(c=>window.changeCurrency(c),other);
   await page.waitForFunction(c=>document.querySelector('#ready').textContent===c,other);
   await checkSelection(other,1);
   assert.ok(!(await page.locator('.bon-achat__carte').innerText()).includes(currency),'no previous currency left');
   await page.evaluate(c=>window.changeCurrency(c),currency);
   await page.waitForFunction(c=>document.querySelector('#ready').textContent===c,currency);
   await page.locator('.bon-achat__montants button').first().click();
   const first=amounts[currency][0];
   await checkSelection(currency,0);
   if(locale==='fr'&&currency==='EUR'){
    await page.locator('.bon-achat').screenshot({path:path.join(process.env.TMPDIR,'cro07-fr-EUR-mobile.png')});
    await page.setViewportSize({width:1280,height:900});
    await page.locator('.bon-achat').screenshot({path:path.join(process.env.TMPDIR,'cro07-fr-EUR-desktop.png')});
    await page.setViewportSize({width:390,height:844});
   }
   await page.evaluate(()=>{window.fetch=async(url,options)=>{
    if(url!=='/api/bon-cadeau/checkout')throw Error('unexpected network');
    window.checkoutBody=JSON.parse(options.body);
    return {ok:true,json:async()=>({clientSecret:'fixture-ui-only'})};
   }});
   await page.locator('#bon-email').fill('buyer@example.invalid');
   await page.locator('.bon-achat__carte > button').click();
   await page.locator('.bon-achat__recap').waitFor();
   assert.equal(await conditions.innerText(),t('conditions'));
   const prix=prices(currency)[0];
   assert.ok((await page.locator('.bon-achat__recap').textContent()).includes(t('recap',{prix})));
   assert.equal(await page.locator('.bon-achat__paiement button').textContent(),t('payer',{prix}));
   const payload=await page.evaluate(()=>window.checkoutBody);assert.equal(payload.montant,first);assert.equal(payload.currency,currency);
   assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  }finally{await page.close();}
 });
 }finally{await browser.close();}
});
