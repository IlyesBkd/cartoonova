import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './upload-harness.mjs';

test('IMAP: preserve HTML-only complaints as text, without activating retouches', async () => {
  const mime = (plain) => [
    'From: demo@example.invalid', 'MIME-Version: 1.0', 'In-Reply-To: <a@example.invalid>',
    'Content-Type: multipart/alternative; boundary=demo', '',
    ...(plain === null ? [] : ['--demo', 'Content-Type: text/plain', '', plain]),
    '--demo', 'Content-Type: text/html; charset=utf-8', '',
    '<style>hidden</style><div>Refund&nbsp;please &amp; thank you</div><script>bad()</script>',
    '<img src="https://example.invalid/tracker"><blockquote>Old message</blockquote>', '--demo--', ''
  ].join('\r\n');
  const rows = [], classified = [];
  class ImapFlow {
    async connect() {} async logout() {} async mailboxOpen() { return {uidNext:4}; }
    async *fetch() { for (const [i,value] of [null,'   ','Plain only'].entries()) yield {uid:i+1,source:Buffer.from(mime(value))}; }
  }
  Object.assign(process.env,{IMAP_HOST:'example.invalid',IMAP_USER:'test',IMAP_PASSWORD:'test'});
  const api = load('lib/imapSync.ts', {
    imapflow:{ImapFlow}, './db':{
      getImapSyncState:async()=>({lastUid:0}), setImapSyncState:async()=>{},
      findOrderByOutboundMessageId:async()=>({id:'test'}),
      insertSupportMessage:async row=>{rows.push(row);return {isNew:true};}
    }, './aiClassify':{classifySupportMessage:async (msg,mark)=>{classified.push(msg.bodyText);assert.equal(mark,undefined);return null;}}
  });
  await api.syncSupportInbox();
  assert.equal(rows.length,3);
  for (const row of rows.slice(0,2)) {
    assert.match(row.bodyText,/Refund\s+please & thank you/);
    assert.match(row.bodyText,/Old message/);
    assert.doesNotMatch(row.bodyText,/hidden|bad\(|tracker|<div>/);
  }
  assert.equal(rows[2].bodyText.trim(),'Plain only');
  assert.deepEqual(classified,rows.map(row=>row.bodyText));
});

test('IMAP: a single-part HTML reply with a storage link stays in SAV without calling replyText', async (t) => {
  const source = Buffer.from([
    'From: demo@example.invalid', 'MIME-Version: 1.0', 'In-Reply-To: <a@example.invalid>',
    'Content-Type: text/html; charset=utf-8', '',
    '<p>Refund please. <a href="https://example.invalid/api/storage/email?token=demo">Portrait</a></p>', ''
  ].join('\r\n'));
  const rows = [];
  const replyText = t.mock.fn(() => null);
  class ImapFlow {
    async connect() {} async logout() {} async mailboxOpen() { return {uidNext:2}; }
    async *fetch() { yield {uid:1, source}; }
  }
  Object.assign(process.env,{IMAP_HOST:'example.invalid',IMAP_USER:'test',IMAP_PASSWORD:'test'});
  const api = load('lib/imapSync.ts', {
    imapflow:{ImapFlow}, './supportIntent':{replyText}, './db':{
      getImapSyncState:async()=>({lastUid:0}), setImapSyncState:async()=>{},
      findOrderByOutboundMessageId:async()=>({id:'test'}),
      insertSupportMessage:async row=>{rows.push(row);return {isNew:true};}
    }, './aiClassify':{classifySupportMessage:async()=>null}
  });
  await api.syncSupportInbox();
  assert.equal(replyText.mock.callCount(), 0);
  assert.deepEqual(rows.map(row => row.bodyText), ['Refund please. Portrait']);
});
