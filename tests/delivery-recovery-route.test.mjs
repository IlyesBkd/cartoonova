import {test} from 'node:test';
import assert from 'node:assert/strict';
import {load} from './upload-harness.mjs';
import {readFileSync} from 'node:fs';

test('scheduled recovery is authenticated and calls only verified reconciliation',async t=>{
  const old=process.env.CRON_SECRET;process.env.CRON_SECRET='test-only';
  t.after(()=>{if(old===undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET=old});
  let calls=0, legacy=0;
  const {GET}=load('app/api/cron/reparer-livraisons/route.ts',{
    '@/lib/recoverFinal':{recoverFinal:async()=>{calls++;return {repaired:1,pending:2}}},
    '@/lib/livraisonsBloquees':{reparerLivraisonsBloquees:async()=>{legacy++;return {reparees:[]}}},
  });
  const request=authorization=>new Request('https://example.invalid',{headers:{authorization}});
  assert.equal((await GET(request('invalid'))).status,401);assert.equal(calls,0);
  const response=await GET(request('Bearer test-only'));assert.equal(legacy,0);assert.equal(calls,1);
  assert.deepEqual(await response.json(),{reparees:1,restantes:2});
  assert.equal(readFileSync(new URL('../vps/crontab',import.meta.url),'utf8').split('\n').filter(line=>/^\*\/10 .* cron-reparer$/.test(line)).length,1);
});
