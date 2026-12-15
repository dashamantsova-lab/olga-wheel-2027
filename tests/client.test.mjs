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
const imageLoader=html.slice(html.indexOf('let loadingCardIndex='),html.indexOf('function showCard(i)'));
function imageSetup(){
 const elements={};const timers=new Map();let timerId=0;const requests=[];
 for(const id of ['card-image','card-frame','card-image-status','card-image-message','card-image-retry']){
  const classes=new Set(['hidden']);elements[id]={style:{},classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)},setAttribute(k,v){this[k]=v},addEventListener(event,fn){this.click=fn}};
 }
 const image=elements['card-image'];image.complete=false;image.naturalWidth=0;
 Object.defineProperty(image,'src',{set(value){requests.push(value)},get(){return requests.at(-1)}});
 const context={$:id=>elements[id],cards:[{name:'Сила'}],cardImages:[1],Date,setTimeout(fn){timers.set(++timerId,fn);return timerId},clearTimeout(id){timers.delete(id)}};
 vm.createContext(context);vm.runInContext(imageLoader,context);
 return {elements,image,requests,timers,load:()=>vm.runInContext('loadCardImage(0)',context)};
}
test('card starts loading before reveal and cached result is not restarted',()=>{
 const s=imageSetup();s.load();assert.equal(s.image.src,'assets/card-1.webp');s.load();assert.equal(s.requests.length,1);
 assert.equal(s.elements['card-image-status'].classList.contains('hidden'),false);
 s.image.naturalWidth=750;s.image.complete=true;s.image.onload();
 assert.equal(s.elements['card-image-status'].classList.contains('hidden'),true);assert.equal(s.image.style.visibility,'visible');assert.equal(s.timers.size,0);
});
test('failed card retries once automatically and manual retry keeps the same card',()=>{
 const s=imageSetup();s.load();s.image.onerror();assert.equal(s.requests.length,2);s.image.onerror();assert.equal(s.requests.length,2);
 assert.equal(s.elements['card-image-retry'].classList.contains('hidden'),false);
 s.elements['card-image-retry'].click();assert.equal(s.requests.length,3);assert.ok(s.requests.every(url=>url.startsWith('assets/card-1.webp')));assert.equal(s.image.alt,'Сила');
});
test('slow image offers retry and late success removes the message',()=>{
 const s=imageSetup();s.load();[...s.timers.values()][0]();assert.equal(s.elements['card-image-retry'].classList.contains('hidden'),false);
 s.image.naturalWidth=750;s.image.onload();assert.equal(s.elements['card-image-status'].classList.contains('hidden'),true);
});


