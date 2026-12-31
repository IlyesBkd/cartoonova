import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './upload-harness.mjs';
const { texteDepuisHtml } = load('lib/texteMail.ts');

test('a pasted photo never hides the customer text that follows it', async () => {
  const texte = await texteDepuisHtml(`<p>Bonjour</p><img src="data:image/jpeg;base64,${'A'.repeat(3_000_000)}"><p>Voici ma demande</p>`);
  assert.match(texte, /Bonjour/); assert.match(texte, /Voici ma demande/); assert.doesNotMatch(texte, /AAAA/);
});
for (const [nom, html] of [
  ['deeply nested', '<p>Bonjour</p>' + '<div>'.repeat(200_000)],
  ['very wide', '<p>Bonjour</p>' + '<b>x</b>'.repeat(200_000)],
  ['unclosed tags', '<p>Bonjour</p>' + '<'.repeat(2_000_000)],
]) test(`hostile email (${nom}) is read quickly and never throws`, async () => {
  const debut = performance.now(), texte = await texteDepuisHtml(html);
  assert.match(texte, /Bonjour/);
  assert.ok(performance.now() - debut < 2000, `${performance.now() - debut} ms`);
});
