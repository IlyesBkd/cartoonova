import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {load} from './upload-harness.mjs';

const id = '12345678-1234-4000-8000-123456789abc';
const fixture = after => {
  assert.ok(existsSync(new URL('../lib/atelierWake.ts', import.meta.url)), 'atelier transport is implemented');
  return load('lib/atelierWake.ts', {'next/server':{after}}).wakeAtelier;
};
test('deferred wake posts only the full UUID and event, with bounded transport and no redirect', async t => {
  process.env.CARTOONOVA_ATELIER_WAKE_TOKEN = 'offline-fixture';
  let task;
  const wake = fixture(fn => {task = fn;});
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null,{status:202}));
  for (const event of ['paid','photos']) {
    const count = fetch.mock.callCount();
    wake(event,id);
    assert.equal(fetch.mock.callCount(),count);
    await task();
    const [url,o] = fetch.mock.calls.at(-1).arguments;
    assert.equal(url,'https://files.cartoonova.com/atelier/wake');
    assert.equal(o.method,'POST'); assert.equal(o.redirect,'error');
    assert.deepEqual(o.headers,{'Content-Type':'application/json',Authorization:'Bearer offline-fixture'});
    assert.deepEqual(JSON.parse(o.body),{event,order_id:id});
    assert.ok(o.signal instanceof AbortSignal);
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('not bounded')),3000);o.signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});
  }
});
test('refusals, network failure, scheduler failure, missing configuration and invalid IDs are isolated',async t=>{
  process.env.CARTOONOVA_ATELIER_WAKE_TOKEN = 'offline-fixture';
  let tasks=[]; const wake=fixture(fn=>tasks.push(fn));
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  wake('photos',id); await tasks.pop()();
  fetch.mock.mockImplementation(async()=>{throw Error('offline');});
  wake('paid',id); await tasks.pop()();
  fixture(()=>{throw Error('scheduler unavailable');})('paid',id);
  wake('paid','short-id'); delete process.env.CARTOONOVA_ATELIER_WAKE_TOKEN; wake('paid',id);
  assert.equal(tasks.length,0);assert.equal(fetch.mock.callCount(),2);
});
