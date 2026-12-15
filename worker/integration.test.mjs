import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHmac} from 'node:crypto';
import worker,{validateInitData,dispatchPurchase} from './index.mjs';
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
const env={INTEGRATION_ENABLED:'true',TELEGRAM_BOT_TOKEN:token,LEADCONVERTER_API_TOKEN:'lc-test-only',LC_CHANNEL_ID:'987',LC_STAGE_ID:'654',PURCHASE_DB:{}};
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
  const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
  return {prepare(query){return {bind(...args){const stmt=sql.prepare(query);return {async first(){return stmt.get(...args)||null;},async run(){return stmt.run(...args);}};}};}};
}
test('concurrent clicks, reopen cooldown and restart do not duplicate API calls',async()=>{
  let calls=0;let release;const gate=new Promise(r=>release=r);const old=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{calls++;assert.equal(url,'https://leadconverter.ru/api/v1/lc-test-only/bot.startFromStage');assert.equal(options.redirect,'manual');assert.equal(options.body.get('user_id'),'1234567890123');assert.equal(options.body.get('bot_stage_id'),'654');assert.equal(options.body.get('channel_id'),'987');assert.equal(options.body.get('variable[wheel_offer_clicked]'),'1');assert.equal(options.body.has('forced'),false);await gate;return new Response('');};
  try {
    const db=storage();const e={...env,PURCHASE_DB:db};const auth=await validateInitData(signed(),token);
    const first=dispatchPurchase(auth,e);
    // Wait until outbound fetch starts, then simulate concurrent request.
    await new Promise(r=>setImmediate(r));
    const second=await dispatchPurchase(auth,e);assert.equal(second.status,409);release();
    assert.equal((await (await first).json()).ok,true);
    assert.equal((await (await dispatchPurchase(auth,e)).json()).duplicate,true);
    assert.equal((await (await dispatchPurchase({...auth,hash:'other-session'},e)).json()).code,'cooldown');assert.equal(calls,1);
  }finally{globalThis.fetch=old;}
});
test('ambiguous upstream error and restart never trigger automatic resending',async()=>{
  let calls=0;const old=globalThis.fetch;globalThis.fetch=async()=>{calls++;throw Error('timeout');};
  try {const e={...env,PURCHASE_DB:storage()};const auth=await validateInitData(signed(),token);for(const hash of [auth.hash,auth.hash,'new-session']){const r=await dispatchPurchase({...auth,hash},e);assert.equal(r.status,409);}assert.equal(calls,1);}finally{globalThis.fetch=old;}
});
test('HTTP 200 error body is not acknowledged as success',async()=>{const old=globalThis.fetch;globalThis.fetch=async()=>new Response('{"error":"bad stage"}');try{const auth=await validateInitData(signed(),token);const r=await dispatchPurchase(auth,{...env,PURCHASE_DB:storage()});assert.equal((await r.json()).ok,false);}finally{globalThis.fetch=old;}});

test('redirects are not followed or acknowledged and do not trigger resending',async()=>{
 const old=globalThis.fetch;let calls=0;globalThis.fetch=async(url,options)=>{calls++;assert.equal(options.redirect,'manual');return new Response(null,{status:302,headers:{Location:'https://other.test/'}});};
 try{const e={...env,PURCHASE_DB:storage()},auth=await validateInitData(signed(),token);assert.equal((await dispatchPurchase(auth,e)).status,409);assert.equal((await dispatchPurchase(auth,e)).status,409);assert.equal(calls,1);}finally{globalThis.fetch=old;}
});

test('diagnostics retain status and fixed category without response secrets or profile',async()=>{
  const old=globalThis.fetch, db=storage();
  globalThis.fetch=async()=>new Response(JSON.stringify({status:422,error:'secret-token and private profile'}),{status:200});
  try {
    await dispatchPurchase(await validateInitData(signed(),token),{...env,PURCHASE_DB:db});
    const record=await db.prepare('SELECT * FROM purchase_diagnostics').bind().first();
    assert.equal(record.http_status,200);assert.equal(record.response_kind,'json_error');assert.equal(record.api_status,422);
    assert.equal(/secret|profile|user_id/.test(JSON.stringify(record)),false);
  }finally{globalThis.fetch=old;}
});

test('test username is checked only after authenticating Telegram HMAC',async()=>{
  const good=signed({user:JSON.stringify({id:1234567890123,username:'DariaMants'})});
  const e={...env,TEST_TELEGRAM_USERNAME:'dariamants',PURCHASE_DB:storage()};
  const old=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;return new Response('ok');};
  try{
    assert.equal((await worker.fetch(request({...event,initData:signed()}),e)).status,403);
    assert.equal((await worker.fetch(request({...event,initData:good.replace('DariaMants','otheruser')}),e)).status,401);
    assert.equal((await worker.fetch(request({...event,initData:good}),e)).status,200);
    assert.equal(calls,1);
  }finally{globalThis.fetch=old;}
});

