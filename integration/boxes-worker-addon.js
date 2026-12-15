/**
 * Paid boxes add-on for the EXISTING olga-wheel-api Cloudflare Worker.
 * Merge routes into existing fetch handler; DO NOT replace /purchase route.
 *
 * Bindings:
 *   BOXES_DB       D1 database
 *   BOXES_GUIDES   private R2 bucket containing guides/variant-1.pdf .. variant-3.pdf
 *   BOT_TOKEN      secret: Telegram bot token (same bot used in LeadConverter)
 *   BOXES_ACTIVATION_SECRET secret: random long token known only to LeadConverter webhook
 *
 * Integration:
 * if (url.pathname.startsWith('/boxes/')) return handleBoxes(request, env);
 *
 * D1 setup: see boxes-schema.sql.
 */
const ALLOWED_ORIGIN='https://dashamantsova-lab.github.io';
const KEYS={1:'guides/variant-1.pdf',2:'guides/variant-2.pdf',3:'guides/variant-3.pdf'};
function json(data,status=200,origin=ALLOWED_ORIGIN){
 return new Response(JSON.stringify(data),{status,headers:{
  'content-type':'application/json; charset=utf-8',
  'cache-control':'no-store','access-control-allow-origin':origin,
  'access-control-allow-methods':'POST, OPTIONS',
  'access-control-allow-headers':'Content-Type, Authorization',
  'vary':'Origin'
 }});
}
function constantTimeHex(a,b){
 if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
 let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;
}
function hex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')}
async function authTelegram(initData,botToken){
 if(typeof initData!=='string'||!initData||initData.length>16384)throw new Error('auth');
 const p=new URLSearchParams(initData),providedHash=p.get('hash');
 if(!providedHash||!/^[a-f0-9]{64}$/i.test(providedHash))throw new Error('auth');
 p.delete('hash');p.delete('signature');
 const check=Array.from(p.entries()).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+v).join('\n');
 const te=new TextEncoder();
 const root=await crypto.subtle.importKey('raw',te.encode('WebAppData'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const keyBytes=await crypto.subtle.sign('HMAC',root,te.encode(botToken));
 const key=await crypto.subtle.importKey('raw',keyBytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const hash=hex(new Uint8Array(await crypto.subtle.sign('HMAC',key,te.encode(check))));
 if(!constantTimeHex(hash,providedHash.toLowerCase()))throw new Error('auth');
 const authDate=Number(p.get('auth_date'));
 if(!Number.isInteger(authDate)||Math.abs(Date.now()/1000-authDate)>86400)throw new Error('auth');
 const u=JSON.parse(p.get('user')||'null');
 if(!u||!Number.isSafeInteger(Number(u.id))||Number(u.id)<=0)throw new Error('auth');
 return Number(u.id);
}
async function sendGuide(env,chatId,variant){
 const object=await env.BOXES_GUIDES.get(KEYS[variant]);
 if(!object)throw new Error('missing-guide');
 const form=new FormData();
 form.set('chat_id',String(chatId));
 form.set('caption','🎁 Твой прогноз «Колесо года — 2027» готов! Сохрани файл и возвращайся к нему в течение года. ✨');
 form.set('document',new Blob([await object.arrayBuffer()],{type:'application/pdf'}),'Колесо_года_2027.pdf');
 const response=await fetch('https://api.telegram.org/bot'+env.BOT_TOKEN+'/sendDocument',{method:'POST',body:form});
 const result=await response.json().catch(()=>({}));
 if(!response.ok||result.ok!==true)throw new Error('telegram-delivery-failed');
}
export async function handleBoxes(request,env){
 const url=new URL(request.url);
 if(!url.pathname.startsWith('/boxes/'))return null;
 const origin=request.headers.get('Origin')||'';
 if(origin&&origin!==ALLOWED_ORIGIN)return json({ok:false,error:'origin'},403);
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{'access-control-allow-origin':ALLOWED_ORIGIN,'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type, Authorization','vary':'Origin'}});
 if(request.method!=='POST')return json({ok:false,error:'method'},405);
 if(!env.BOXES_DB||!env.BOXES_GUIDES||!env.BOT_TOKEN||!env.BOXES_ACTIVATION_SECRET)return json({ok:false,error:'not-configured'},503);
 let body;try{body=await request.json()}catch{return json({ok:false,error:'invalid-json'},400)}
 if(url.pathname==='/boxes/activate'){
   const token=request.headers.get('Authorization')||'';
   if(!constantTimeHex(token,'Bearer '+env.BOXES_ACTIVATION_SECRET))return json({ok:false,error:'unauthorized'},401);
   const id=Number(body.telegram_id);
   if(!Number.isSafeInteger(id)||id<=0)return json({ok:false,error:'invalid-id'},400);
   await env.BOXES_DB.prepare('INSERT OR IGNORE INTO box_orders (telegram_id) VALUES (?)').bind(id).run();
   return json({ok:true,activated:true});
 }
 let id;try{id=await authTelegram(body.initData,env.BOT_TOKEN)}catch{return json({ok:false,error:'auth'},401)}
 const row=await env.BOXES_DB.prepare('SELECT choice,delivered FROM box_orders WHERE telegram_id=?').bind(id).first();
 if(!row)return json({ok:false,error:'not-paid'},403);
 if(url.pathname==='/boxes/status')return json({ok:true,paid:true,choice:row.choice,delivered:!!row.delivered});
 if(url.pathname==='/boxes/choose'){
   const requested=Number(body.choice);
   if(![1,2,3].includes(requested))return json({ok:false,error:'invalid-choice'},400);
   if(row.choice!==null&&row.choice!==requested)return json({ok:true,choice:row.choice,delivered:!!row.delivered,alreadyChosen:true});
   // A single atomic SQL update makes the selection immutable.
   await env.BOXES_DB.prepare('UPDATE box_orders SET choice=?,chosen_at=CURRENT_TIMESTAMP WHERE telegram_id=? AND choice IS NULL').bind(requested,id).run();
   const claimed=await env.BOXES_DB.prepare('SELECT choice,delivered FROM box_orders WHERE telegram_id=?').bind(id).first();
   if(claimed.choice!==requested)return json({ok:true,choice:claimed.choice,delivered:!!claimed.delivered,alreadyChosen:true});
   if(claimed.delivered)return json({ok:true,choice:requested,delivered:true});
   try{
     await sendGuide(env,id,requested);
     await env.BOXES_DB.prepare('UPDATE box_orders SET delivered=1,delivered_at=CURRENT_TIMESTAMP WHERE telegram_id=? AND choice=?').bind(id,requested).run();
     return json({ok:true,choice:requested,delivered:true});
   }catch(e){
     return json({ok:false,error:'delivery-pending',choice:requested},503);
   }
 }
 return json({ok:false,error:'not-found'},404);
}
