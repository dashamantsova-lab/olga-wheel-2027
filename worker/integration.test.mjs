import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import worker,{validateInitData,PurchaseGuard} from './index.mjs';
const token='123456:test-token-only';
function signed(overrides={}) {
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:1234567890123}),signature:'telegram-signature',...overrides});
  const data=[...p].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>`${k}=${v}`).join('\n');
  const secret=createHmac('sha256','WebAppData').update(token).digest();
  p.set('hash',createHmac('sha256',secret).update(data).digest('hex'));return p.toString();
}
const origin='https://dashamantsova-lab.github.io';
const request=(body,headers={},method='POST')=>new Request('https://worker/purchase',{method,headers:{Origin:origin,'Content-Type':'application/json',...headers},...(method==='POST'?{body:JSON.stringify(body)}:{})});
const event={event:'purchase',source:'offer',initData:signed()};
const env={INTEGRATION_ENABLED:'true',TELEGRAM_BOT_TOKEN:token,LEADCONVERTER_API_TOKEN:'lc-test-only',LC_CHANNEL_ID:'987',LC_STAGE_ID:'654',PURCHASE_GUARD:{}};
test('valid Telegram HMAC preserves 52-bit user ID and signature field',async()=>assert.equal((await validateInitData(signed(),token)).userId,'1234567890123'));
test('rejects tampered user and wrong bot',async()=>{await assert.rejects(validateInitData(signed().replace('1234567890123','999'),token));await assert.rejects(validateInitData(signed(),'wrong'));});
test('rejects expired and future data',async()=>{await assert.rejects(validateInitData(signed({auth_date:'1'}),token));await assert.rejects(validateInitData(signed({auth_date:String(Math.floor(Date.now()/1000)+60)}),token));});
test('rejects duplicate parameters and missing user',async()=>{await assert.rejects(validateInitData(signed()+'&user=x',token));await assert.rejects(validateInitData(signed({user:'null'}),token));});
test('only exact origin and POST JSON are accepted',async()=>{assert.equal((await worker.fetch(request(event,{Origin:'https://evil.test'}),env)).status,403);assert.equal((await worker.fetch(request(event,{},'GET'),env)).status,405);assert.equal((await worker.fetch(request(event,{'Content-Type':'text/plain'}),env)).status,415);});
test('CORS preflight limits method and headers',async()=>{const r=await worker.fetch(request(null,{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'},'OPTIONS'),env);assert.equal(r.status,204);assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);assert.equal((await worker.fetch(request(null,{'Access-Control-Request-Method':'DELETE'},'OPTIONS'),env)).status,403);});
test('unconfigured and disabled deployment cannot send',async()=>{assert.equal((await worker.fetch(request(event),{})).status,503);assert.equal((await worker.fetch(request(event),{...env,INTEGRATION_ENABLED:'false'})).status,503);});
test('rejects forged auth, other events and oversize bodies',async()=>{assert.equal((await worker.fetch(request({...event,initData:'bad'}),env)).status,401);assert.equal((await worker.fetch(request({...event,source:'anything'}),env)).status,400);assert.equal((await worker.fetch(request({...event,initData:'x'.repeat(17000)}),env)).status,413);});
test('test allowlist blocks other users',async()=>assert.equal((await worker.fetch(request(event),{...env,TEST_TELEGRAM_USER_ID:'42'})).status,403));
function storage() {
  let value;let lock=Promise.resolve();
  const tx={get:async()=>structuredClone(value),put:async(k,v)=>{value=structuredClone(v);}};
  return {transaction(fn){const result=lock.then(()=>fn(tx));lock=result.catch(()=>{});return result;}};
}
const internal=auth=>new Request('https://guard/purchase',{method:'POST',body:JSON.stringify(auth)});
test('concurrent clicks, reopen cooldown and restart do not duplicate API calls',async()=>{
  let calls=0;let release;const gate=new Promise(r=>release=r);const old=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{calls++;assert.equal(url,'https://leadconverter.ru/api/v1/lc-test-only/bot.startFromStage');assert.equal(options.body.get('user_id'),'1234567890123');assert.equal(options.body.get('bot_stage_id'),'654');assert.equal(options.body.get('channel_id'),'987');assert.equal(options.body.has('forced'),false);await gate;return new Response('');};
  try {
    const ctx={storage:storage()};const guard=new PurchaseGuard(ctx,env);const auth=await validateInitData(signed(),token);
    const first=guard.fetch(internal(auth));
    // Wait until outbound fetch starts, then simulate concurrent request.
    await new Promise(r=>setImmediate(r));
    const second=await guard.fetch(internal(auth));assert.equal(second.status,409);release();
    assert.equal((await (await first).json()).ok,true);
    const restarted=new PurchaseGuard(ctx,env);assert.equal((await (await restarted.fetch(internal(auth))).json()).duplicate,true);
    assert.equal((await (await restarted.fetch(internal({...auth,hash:'other-session'}))).json()).code,'cooldown');assert.equal(calls,1);
  }finally{globalThis.fetch=old;}
});
test('ambiguous upstream error and restart never trigger automatic resending',async()=>{
  let calls=0;const old=globalThis.fetch;globalThis.fetch=async()=>{calls++;throw Error('timeout');};
  try {const ctx={storage:storage()};const auth=await validateInitData(signed(),token);for(const hash of [auth.hash,auth.hash,'new-session']){const r=await new PurchaseGuard(ctx,env).fetch(internal({...auth,hash}));assert.equal(r.status,409);}assert.equal(calls,1);}finally{globalThis.fetch=old;}
});
test('HTTP 200 error body is not acknowledged as success',async()=>{const old=globalThis.fetch;globalThis.fetch=async()=>new Response('{"error":"bad stage"}');try{const auth=await validateInitData(signed(),token);const r=await new PurchaseGuard({storage:storage()},env).fetch(internal(auth));assert.equal((await r.json()).ok,false);}finally{globalThis.fetch=old;}});
