/** Telegram gift selection + one-time LeadConverter randomizer dispatch.
 * Reuses PURCHASE_DB, TELEGRAM_BOT_TOKEN, LEADCONVERTER_API_TOKEN, LC_CHANNEL_ID.
 * No R2, no uploaded documents, no /start. LC owns all PDF messages and branches.
 * Stage 6755721 was read from the actual existing randomizer in funnel 293446.
 */
const BOX_ORIGIN='https://dashamantsova-lab.github.io';
const BOX_RANDOMIZER_STAGE='6755721';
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
function boxPublic(row,dispatch){
 const accepted=dispatch?.status==='accepted'||row.delivery_state==='delivered';
 return {ok:true,access:true,choice:row.choice,accepted,status:accepted?'accepted':dispatch?.status||'ready',deliveryState:accepted?'accepted':dispatch?.status||'ready',cover:row.choice?'assets/forecast-cover-1.webp':null};
}
export async function handleBoxes(request,env){
 const path=new URL(request.url).pathname,origin=request.headers.get('Origin');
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
  if(path==='/boxes/activate'){
   if(origin||!await boxAdmin(request,env))return boxReply({ok:false,error:'unauthorized'},401);
   const id=String(body.telegram_id||'');if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id)))return boxReply({ok:false,error:'invalid-id'},400);
   await db.prepare('INSERT OR IGNORE INTO box_orders (telegram_id,created_at) VALUES (?,?)').bind(id,now).run();return boxReply({ok:true,activated:true});
  }
  if(!['/boxes/status','/boxes/choose','/boxes/deliver'].includes(path))return boxReply({ok:false,error:'not-found'},404);
  if(origin!==BOX_ORIGIN)return boxReply({ok:false,error:'origin'},403);
  let auth;try{auth=await validateInitData(body.initData,env.TELEGRAM_BOT_TOKEN)}catch{return boxReply({ok:false,error:'auth'},401)}
  const id=auth.userId;
  // Owner-requested policy: LC owns the payment gate. No payment claim is inferred here.
  // A valid Telegram identity may initialize its own persistent choice/dispatch state.
  await db.prepare('INSERT OR IGNORE INTO box_orders (telegram_id,created_at) VALUES (?,?)').bind(id,now).run();
  let row=await db.prepare('SELECT * FROM box_orders WHERE telegram_id=?').bind(id).first();
  if(!env.LEADCONVERTER_API_TOKEN||!/^\d+$/.test(env.LC_CHANNEL_ID||''))return boxReply({ok:false,error:'not-configured'},503);
  let previous=await db.prepare('SELECT * FROM box_dispatch_requests WHERE telegram_id=?').bind(id).first();
  if(path==='/boxes/status')return boxReply(boxPublic(row,previous));
  if(path==='/boxes/choose'){
   if(!Number.isInteger(body.choice)||![1,2,3].includes(body.choice))return boxReply({ok:false,error:'invalid-choice'},400);
   await db.prepare('UPDATE box_orders SET choice=?,chosen_at=? WHERE telegram_id=? AND choice IS NULL').bind(body.choice,now,id).run();
   row=await db.prepare('SELECT * FROM box_orders WHERE telegram_id=?').bind(id).first();return boxReply({...boxPublic(row,previous),alreadyChosen:row.choice!==body.choice});
  }
  if(!row.choice)return boxReply({ok:false,error:'choose-first'},409);
  if(boxPublic(row,previous).accepted)return boxReply({...boxPublic(row,previous),duplicate:true});
  if(previous&&['sending','uncertain'].includes(previous.status))return boxReply({ok:false,error:previous.status==='sending'&&now-previous.updated_at<60000?'delivery-pending':'delivery-uncertain'},409);
  const attempt=crypto.randomUUID();
  const claim=await db.prepare("INSERT INTO box_dispatch_requests (telegram_id,status,attempt_id,created_at,updated_at) VALUES (?1,'sending',?2,?3,?3) ON CONFLICT(telegram_id) DO UPDATE SET status='sending',attempt_id=?2,updated_at=?3 WHERE box_dispatch_requests.status='retry' RETURNING telegram_id").bind(id,attempt,now).first();
  if(!claim)return boxReply({ok:false,error:'delivery-pending'},409);
  let status='uncertain';
  try{
   const form=new URLSearchParams({user_id:id,channel_id:env.LC_CHANNEL_ID,bot_stage_id:BOX_RANDOMIZER_STAGE});
   form.set('variable[wheel_box_chosen]',String(row.choice));form.set('variable[wheel_guide_requested]','1');
   if(env.LEADCONVERTER_SECRET)form.set('secret',env.LEADCONVERTER_SECRET);
   const response=await fetch('https://leadconverter.ru/api/v1/'+encodeURIComponent(env.LEADCONVERTER_API_TOKEN)+'/bot.startFromStage',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form,redirect:'manual',signal:AbortSignal.timeout(12000)});
   const text=(await response.text()).trim();
   if(response.status===200&&['','ok','"ok"'].includes(text))status='accepted';
   else if(response.status>=400&&response.status<500)status='retry';
   else{try{if(JSON.parse(text)?.error)status='retry'}catch{}}
  }catch{/* Never log credential-bearing URLs, profiles, initData or exceptions. */}
  // Accepted means LC accepted the scenario launch, not a Telegram delivery receipt.
  await db.prepare('UPDATE box_dispatch_requests SET status=?,updated_at=? WHERE telegram_id=? AND attempt_id=?').bind(status,Date.now(),id,attempt).run();
  if(status==='accepted')return boxReply({...boxPublic(row,{status}),accepted:true,status:'accepted'});
  return boxReply({ok:false,error:status==='retry'?'delivery-retry':'delivery-uncertain'},status==='retry'?503:409);
 }catch{return boxReply({ok:false,error:'unavailable'},503)}
}
