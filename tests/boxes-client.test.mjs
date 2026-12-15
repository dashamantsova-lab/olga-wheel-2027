import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../assets/boxes.js',import.meta.url),'utf8');
const deliver=source.slice(source.indexOf('async function deliver(){'),source.indexOf(' for(let i=1;i<=3;i++){'));
function setup(post){let closes=0;const notices=[];const button={disabled:false};const ctx={post,preview:false,tg:{close(){closes++}},el:()=>button,message:m=>notices.push(m)};vm.runInNewContext('let busy=false,choice=1,accepted=false;'+deliver+';this.deliver=deliver;',ctx);return {ctx,button,notices,get closes(){return closes}}}
test('new CTA closes after accepted acknowledgment and repeat does not dispatch again',async()=>{let calls=0;const s=setup(async()=>{calls++;return{accepted:true}});await s.ctx.deliver();await s.ctx.deliver();assert.equal(calls,1);assert.equal(s.closes,2)});
test('pending click locks second click until result',async()=>{let release,count=0;const s=setup(async()=>{count++;return new Promise(r=>release=r)});const a=s.ctx.deliver();await s.ctx.deliver();assert.equal(s.button.disabled,true);release({accepted:true});await a;assert.equal(count,1)});
test('error keeps app open; status reconciliation never re-dispatches',async()=>{const calls=[];const s=setup(async path=>{calls.push(path);if(path==='/deliver')throw Error('network');return{accepted:false}});await s.ctx.deliver();assert.deepEqual(calls,['/deliver','/status']);assert.equal(s.closes,0);assert.equal(s.button.disabled,false)});
