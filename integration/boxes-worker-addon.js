/** Merge with current Worker; uses its validateInitData. Route before Origin guard.
 * PURCHASE_DB and TELEGRAM_BOT_TOKEN are existing bindings; BOXES_GUIDES is private R2.
 * Activation bearer is existing bot token, rendered in LC as ({channel.token}).
 * Never log request bodies, headers, initData, Telegram URLs or upstream errors.
 */
const BOX_ORIGIN='https://dashamantsova-lab.github.io';
const BOX_GUIDES={
 1:{key:'guides/variant-1.pdf',sha256:'e363d32db9129fd6c24e5945d555beb1aacaffa531afe7c5f97de4d0fc5cfa41'},
 2:{key:'guides/variant-2.pdf',sha256:'3e2b7f7e13734abd5807768f58128734968ad7698b8b3ab1e698061a96f656c4'},
 3:{key:'guides/variant-3.pdf',sha256:'2d093abf5d1393d43e1835e74d5931904af92e166e5e240312e4087e769a6169'}
};
function boxReply(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':BOX_ORIGIN,'Vary':'Origin'}})}
async function boxAdmin(request,env){
 const hash=s=>crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
 const x=new Uint8Array(await hash(request.headers.get('Authorization')||'')),y=new Uint8Array(await hash('Bearer '+env.TELEGRAM_BOT_TOKEN));let diff=0;
 for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
async function boxBody(request){
 const reader=request.body?.getReader();if(!reader)throw Error('body');let size=0;const chunks=[];
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16000){await reader.cancel();throw Error('body')}chunks.push(value)}
 const data=new Uint8Array(size);let at=0;for(const chunk of chunks){data.set(chunk,at);at+=chunk.length}return JSON.parse(new TextDecoder().decode(data));
}
function boxPublic(row){return {ok:true,paid:true,choice:row.choice,delivered:row.delivery_state==='delivered',deliveryState:row.delivery_state,cover:row.choice?'assets/forecast-cover-'+row.choice+'.webp':null}}
export function boxCaption(firstName){
 const name=typeof firstName==='string'?firstName.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,100):'';
 return '🎁 '+(name?name+', ':'')+'твой прогноз «Колесо года — 2027» готов!\n\nТы открыла свою волшебную коробочку, и теперь можешь познакомиться с подсказками на предстоящий год. ✨\n\nВнутри — девять сфер жизни, карты Таро, их трактовки и ориентиры, на которые стоит обратить внимание.\n\nСохрани прогноз, чтобы возвращаться к нему в течение года ❤️';
}
async function boxGuide(env,choice){
 const guide=BOX_GUIDES[choice],object=await env.BOXES_GUIDES.get(guide.key);if(!object)throw Error('guide');
 const bytes=await object.arrayBuffer();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
 if(hash!==guide.sha256)throw Error('guide');return bytes;
}
export async function handleBoxes(request,env){
 const url=new URL(request.url),origin=request.headers.get('Origin');
 if(origin&&origin!==BOX_ORIGIN)return boxReply({ok:false,error:'origin'},403);
 if(request.method==='OPTIONS'){
  if(origin!==BOX_ORIGIN||request.headers.get('Access-Control-Request-Method')!=='POST'||(request.headers.get('Access-Control-Request-Headers')||'').split(',').some(h=>h.trim()&&h.trim().toLowerCase()!=='content-type'))return boxReply({ok:false,error:'origin'},403);
  return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':BOX_ORIGIN,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin','Access-Control-Max-Age':'600'}});
 }
 if(request.method!=='POST')return boxReply({ok:false,error:'method'},405);
 if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))return boxReply({ok:false,error:'content-type'},415);
 if(!env.PURCHASE_DB||!env.TELEGRAM_BOT_TOKEN)return boxReply({ok:false,error:'not-configured'},503);
 let body;try{body=await boxBody(request)}catch{return boxReply({ok:false,error:'body'},400)}
 const db=env.PURCHASE_DB,now=Date.now();
 try{
  if(url.pathname==='/boxes/activate'){
   if(origin||!await boxAdmin(request,env))return boxReply({ok:false,error:'unauthorized'},401);
   const id=String(body.telegram_id||'');if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id)))return boxReply({ok:false,error:'invalid-id'},400);
   await db.prepare('INSERT OR IGNORE INTO box_orders (telegram_id,created_at) VALUES (?,?)').bind(id,now).run();return boxReply({ok:true,activated:true});
  }
  if(!['/boxes/status','/boxes/choose','/boxes/deliver'].includes(url.pathname))return boxReply({ok:false,error:'not-found'},404);
  if(origin!==BOX_ORIGIN)return boxReply({ok:false,error:'origin'},403);
  let auth;try{auth=await validateInitData(body.initData,env.TELEGRAM_BOT_TOKEN)}catch{return boxReply({ok:false,error:'auth'},401)}
  const id=auth.userId;let row=await db.prepare('SELECT * FROM box_orders WHERE telegram_id=?').bind(id).first();
  if(!row)return boxReply({ok:false,error:'not-paid'},403);
  if(url.pathname==='/boxes/status'){
   if(!env.BOXES_GUIDES)return boxReply({ok:false,error:'not-configured'},503);return boxReply(boxPublic(row));
  }
  if(url.pathname==='/boxes/choose'){
   if(!env.BOXES_GUIDES)return boxReply({ok:false,error:'not-configured'},503);
   if(!Number.isInteger(body.choice)||![1,2,3].includes(body.choice))return boxReply({ok:false,error:'invalid-choice'},400);
   await db.prepare('UPDATE box_orders SET choice=?,chosen_at=? WHERE telegram_id=? AND choice IS NULL').bind(body.choice,now,id).run();
   row=await db.prepare('SELECT * FROM box_orders WHERE telegram_id=?').bind(id).first();return boxReply({...boxPublic(row),alreadyChosen:row.choice!==body.choice});
  }
  if(!row.choice)return boxReply({ok:false,error:'choose-first'},409);
  if(row.delivery_state==='delivered')return boxReply({...boxPublic(row),duplicate:true});
  if(['sending','uncertain'].includes(row.delivery_state))return boxReply({ok:false,error:row.delivery_state==='sending'&&now-row.attempted_at<60000?'delivery-pending':'delivery-uncertain',choice:row.choice},409);
  if(!env.BOXES_GUIDES)return boxReply({ok:false,error:'not-configured'},503);
  let bytes;try{bytes=await boxGuide(env,row.choice)}catch{return boxReply({ok:false,error:'guide-unavailable'},503)}
  const attempt=crypto.randomUUID();
  const claim=await db.prepare("UPDATE box_orders SET delivery_state='sending',attempt_id=?,attempted_at=? WHERE telegram_id=? AND delivery_state IN ('ready','retry') RETURNING choice").bind(attempt,now,id).first();
  if(!claim)return boxReply({ok:false,error:'delivery-pending'},409);
  const signedUser=JSON.parse(new URLSearchParams(body.initData).get('user'));
  const form=new FormData();form.set('chat_id',id);form.set('caption',boxCaption(signedUser.first_name));form.set('document',new Blob([bytes],{type:'application/pdf'}),'Колесо_года_2027.pdf');
  let reply;
  try{
   const response=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendDocument',{method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(25000)});reply=await response.json();
   if(reply?.ok===false){await db.prepare("UPDATE box_orders SET delivery_state='retry' WHERE telegram_id=? AND attempt_id=?").bind(id,attempt).run();return boxReply({ok:false,error:'delivery-retry',choice:row.choice},503)}
   if(!response.ok||reply?.ok!==true||!Number.isSafeInteger(reply.result?.message_id))throw Error('uncertain');
  }catch{
   await db.prepare("UPDATE box_orders SET delivery_state='uncertain' WHERE telegram_id=? AND attempt_id=?").bind(id,attempt).run().catch(()=>{});return boxReply({ok:false,error:'delivery-uncertain',choice:row.choice},409);
  }
  await db.batch([
   db.prepare("UPDATE box_orders SET delivery_state='delivered',delivered_at=?,telegram_message_id=? WHERE telegram_id=? AND attempt_id=?").bind(now,reply.result.message_id,id,attempt),
   db.prepare('INSERT OR IGNORE INTO box_delivery_events (telegram_id,variant,telegram_message_id,delivered_at) VALUES (?,?,?,?)').bind(id,row.choice,reply.result.message_id,now)
  ]);
  return boxReply({...boxPublic({...row,delivery_state:'delivered'}),delivered:true});
 }catch{return boxReply({ok:false,error:'unavailable'},503)}
}