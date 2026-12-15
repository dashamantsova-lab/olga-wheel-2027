import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const script=html.slice(html.indexOf('const purchaseEndpoint='),html.indexOf("window.addEventListener('pageshow'"));
function setup(fetch,initData='signed-telegram-data') {
  const elements=Object.fromEntries(['offer','limit-offer'].map(id=>[id,{disabled:false,addEventListener(e,fn){this.fn=fn;}}]));
  let closes=0;const alerts=[];
  const context={tg:{initData,close(){closes++;},showAlert(m){alerts.push(m);}},$:id=>elements[id],fetch,AbortController,setTimeout,clearTimeout,window:{alert:m=>alerts.push(m)}};
  vm.runInNewContext(script,context);
  return {elements,alerts,get closes(){return closes;},click:id=>elements[id].fn({currentTarget:{id}})};
}
test('both CTA use Worker and close only on sent acknowledgment',async()=>{for(const id of ['offer','limit-offer']){let calls=0;const s=setup(async(url,opt)=>{calls++;assert.equal(url,'https://olga-wheel-api.dashamantsova13.workers.dev/purchase');assert.equal(JSON.parse(opt.body).source,id);assert.equal(JSON.parse(opt.body).initData,'signed-telegram-data');return {ok:true,json:async()=>({ok:true,status:'sent'})};});await s.click(id);assert.equal(calls,1);assert.equal(s.closes,1);assert.equal(s.alerts.length,0);}});
test('missing initData never calls Worker or closes',async()=>{const s=setup(()=>assert.fail('unexpected fetch'),'');await s.click('offer');assert.equal(s.closes,0);assert.equal(s.alerts.length,1);});
test('HTTP failure, timeout and malformed response keep app open',async()=>{for(const fetch of [async()=>({ok:false,json:async()=>({ok:false,code:'unknown'})}),async()=>{throw Error('network');},async()=>({ok:true,json:async()=>{throw Error('json');}})]){const s=setup(fetch);await s.click('offer');assert.equal(s.closes,0);assert.equal(s.alerts.length,1);assert.equal(s.elements.offer.disabled,false);}});
test('concurrent CTA clicks send exactly one request',async()=>{let release;let calls=0;const s=setup(async()=>{calls++;await new Promise(r=>release=r);return {ok:true,json:async()=>({ok:true,status:'sent'})};});const first=s.click('offer');await s.click('limit-offer');assert.equal(calls,1);assert.equal(s.elements.offer.disabled,true);release();await first;assert.equal(s.closes,1);});
