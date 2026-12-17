import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {load} from './upload-harness.mjs';

test('delivery survives provider silence without relaxing ordinary SQL guards', async t => {
  const env = {VERCEL:'1', DATABASE_URL:'postgres://localhost/test', DATABASE_SSH_HOST:'mock', DATABASE_SSH_USER:'mock', DATABASE_SSH_PRIVATE_KEY:'fixture', DATABASE_SSH_HOST_KEY_SHA256:'a'.repeat(64)};
  const original = {...process.env}; Object.assign(process.env, env);
  t.after(()=>{for (const k of Object.keys(env)) {if(original[k]===undefined) delete process.env[k]; else process.env[k]=original[k];}});
  class Client extends EventEmitter {
    connect(){ this.emit('ready'); }
    forwardOut(a,b,c,d,cb){ const s=new EventEmitter(); s.destroy=()=>{s.destroyed=true;s.emit('close');}; cb(null,s); }
    end(){}
  }
  const {withFreshDatabaseClient}=load('lib/db.ts',{ssh2:{Client},postgres:(_,options)=>({...options,end:async()=>{}})});
  t.mock.timers.enable({apis:['setTimeout']});
  for(const role of [undefined,'delivery']) await withFreshDatabaseClient(async db=>{
    const socket=await db.socket({host:['localhost'],port:[5432]});socket.emit('data',Buffer.of(1));
    t.mock.timers.tick(16000);assert.equal(!!socket.destroyed,role!=='delivery');
    if(role==='delivery'){assert.ok(db.idle_timeout>=60 && db.max_lifetime>=90);t.mock.timers.tick(90000);assert.ok(socket.destroyed);}
  },role);
});
