const ORIGIN = 'https://dashamantsova-lab.github.io';
const MAX_AGE = 3600;
const enc = new TextEncoder();
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers: {'Content-Type':'application/json', 'Cache-Control':'no-store', ...headers}});
async function hmac(key, value) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, {name:'HMAC',hash:'SHA-256'}, false, ['sign','verify']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(value)));
}
export async function validateInitData(raw, token, now = Date.now()) {
  if (typeof raw !== 'string' || raw.length > 12000 || !raw) throw Error('auth');
  const p = new URLSearchParams(raw);
  if ([...p.keys()].some((key, i, keys) => keys.indexOf(key) !== i)) throw Error('auth');
  const hash = p.get('hash');
  if (!/^[a-f0-9]{64}$/.test(hash || '')) throw Error('auth');
  p.delete('hash');
  const data = [...p].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => `${k}=${v}`).join('\n');
  const secret = await hmac('WebAppData', token);
  const key = await crypto.subtle.importKey('raw', secret, {name:'HMAC',hash:'SHA-256'}, false, ['verify']);
  const bytes = Uint8Array.from(hash.match(/../g), x => parseInt(x,16));
  if (!await crypto.subtle.verify('HMAC', key, bytes, enc.encode(data))) throw Error('auth');
  const date = Number(p.get('auth_date'));
  if (!Number.isSafeInteger(date) || date <= 0 || date > now/1000 + 30 || now/1000 - date > MAX_AGE) throw Error('auth');
  const user = JSON.parse(p.get('user') || 'null');
  if (!Number.isSafeInteger(user?.id) || user.id <= 0 || user.is_bot) throw Error('auth');
  return {userId: String(user.id), username: typeof user.username === 'string' ? user.username.toLowerCase() : '', hash, expires: (date + MAX_AGE) * 1000};
}
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/boxes/')) return handleBoxes(request,env);
    const origin = request.headers.get('Origin');
    if (origin !== ORIGIN) return json({ok:false,code:'origin'},403);
    const cors = {'Access-Control-Allow-Origin':ORIGIN,'Vary':'Origin'};
    const reply = (body,status) => json(body,status,cors);
    if (new URL(request.url).pathname !== '/purchase') return reply({ok:false,code:'not_found'},404);
    if (request.method === 'OPTIONS') {
      if (request.headers.get('Access-Control-Request-Method') !== 'POST' || (request.headers.get('Access-Control-Request-Headers') || '').split(',').some(x => x.trim() && x.trim().toLowerCase() !== 'content-type')) return reply({ok:false},403);
      return new Response(null,{status:204,headers:{...cors,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'}});
    }
    if (request.method !== 'POST') return reply({ok:false,code:'method'},405);
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return reply({ok:false,code:'content_type'},415);
    if (Number(request.headers.get('Content-Length')) > 16000) return reply({ok:false,code:'too_large'},413);
    // Read a bounded body even if Content-Length was omitted or forged.
    const reader = request.body?.getReader();
    if (!reader) return reply({ok:false,code:'body'},400);
    let size = 0; const chunks = [];
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.length; if (size > 16000) {await reader.cancel();return reply({ok:false,code:'too_large'},413);} chunks.push(value);
    }
    let body;
    try {const all = new Uint8Array(size);let pos=0;for(const c of chunks){all.set(c,pos);pos+=c.length;}body=JSON.parse(new TextDecoder().decode(all));} catch {return reply({ok:false,code:'body'},400);}
    if (!['offer','limit-offer'].includes(body?.source) || body?.event !== 'purchase') return reply({ok:false,code:'event'},400);
    if (env.INTEGRATION_ENABLED !== 'true' || !env.TELEGRAM_BOT_TOKEN || !env.LEADCONVERTER_API_TOKEN || !/^\d+$/.test(env.LC_CHANNEL_ID || '') || !/^\d+$/.test(env.LC_STAGE_ID || '') || !env.PURCHASE_DB) return reply({ok:false,code:'unavailable'},503);
    let auth;
    try {auth = await validateInitData(body.initData,env.TELEGRAM_BOT_TOKEN);} catch {return reply({ok:false,code:'auth'},401);}
    if (env.TEST_TELEGRAM_USER_ID && env.TEST_TELEGRAM_USER_ID !== auth.userId) return reply({ok:false,code:'test_only'},403);
    if (env.TEST_TELEGRAM_USERNAME && env.TEST_TELEGRAM_USERNAME.toLowerCase().replace(/^@/,'') !== auth.username) return reply({ok:false,code:'test_only'},403);
    try {
      const result=await dispatchPurchase(auth,env);
      return new Response(result.body,{status:result.status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
    } catch {return reply({ok:false,code:'unavailable'},503);}
  }
};
// Atomic SQL claims survive Worker restarts. No raw initData or user profile is stored.
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
async function digest(text) {return hex(await crypto.subtle.digest('SHA-256',enc.encode(text)));}
export async function dispatchPurchase(auth,env) {
  const now=Date.now(), db=env.PURCHASE_DB;
  const subscriber=await digest(`${env.LC_CHANNEL_ID}:${env.LC_STAGE_ID}:${auth.userId}`);
  const key=await digest(`${subscriber}:${auth.hash}`);
  const claim=await db.prepare(`INSERT INTO purchase_requests (request_key,subscriber_key,status,created_at,expires_at)
    SELECT ?1,?2,'pending',?3,?4
    WHERE NOT EXISTS (SELECT 1 FROM purchase_requests WHERE subscriber_key=?2 AND
      ((status!='sent' AND expires_at>?3) OR created_at>?3-120000))
    ON CONFLICT(request_key) DO NOTHING RETURNING request_key`).bind(key,subscriber,now,auth.expires+30000).first();
  if(!claim) {
    const previous=await db.prepare('SELECT status FROM purchase_requests WHERE request_key=?1').bind(key).first();
    if(previous?.status==='sent') return json({ok:true,status:'sent',duplicate:true});
    const latest=previous || await db.prepare('SELECT status FROM purchase_requests WHERE subscriber_key=?1 ORDER BY created_at DESC LIMIT 1').bind(subscriber).first();
    return json({ok:false,code:latest?.status==='sent'?'cooldown':latest?.status||'unknown'},409);
  }
  let status='unknown', httpStatus=null, responseKind='exception', apiStatus=null;
  try {
    const body=new URLSearchParams({user_id:auth.userId,channel_id:env.LC_CHANNEL_ID,bot_stage_id:env.LC_STAGE_ID});
    body.set('variable[wheel_offer_clicked]','1');
    if(env.LEADCONVERTER_SECRET)body.set('secret',env.LEADCONVERTER_SECRET);
    const response=await fetch(`https://leadconverter.ru/api/v1/${encodeURIComponent(env.LEADCONVERTER_API_TOKEN)}/bot.startFromStage`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,redirect:'manual',signal:AbortSignal.timeout(12000)});
    const text=(await response.text()).trim();
    httpStatus=response.status;
    responseKind=text===''?'empty':text==='ok'||text==='"ok"'?'ok':text.startsWith('<')?'html':'other';
    try {const parsed=JSON.parse(text);if(parsed && typeof parsed==='object'){responseKind=parsed.error?'json_error':'json';if(Number.isInteger(parsed.status))apiStatus=parsed.status;}} catch {}
    if(response.status===200 && ['', 'ok', '"ok"'].includes(text))status='sent';
  }catch(e){responseKind=e?.name==='TimeoutError'?'timeout':e?.name==='TypeError'?'type_error':'exception';/* Never log outbound URL, credentials, initData or upstream exceptions. */}
  // Store only status numbers and fixed categories, never response text or profiles.
  await db.prepare('INSERT OR REPLACE INTO purchase_diagnostics (request_key,http_status,response_kind,api_status,created_at) VALUES (?1,?2,?3,?4,?5)').bind(key,httpStatus,responseKind,apiStatus,now).run().catch(()=>{});
  // If this write fails, pending stays persisted and prevents a blind retry.
  await db.prepare('UPDATE purchase_requests SET status=?1 WHERE request_key=?2').bind(status,key).run();
  // Retain expired claims for another day; they can no longer authenticate.
  await db.prepare('DELETE FROM purchase_requests WHERE expires_at<?1').bind(now-86400000).run().catch(()=>{});
  await db.prepare('DELETE FROM purchase_diagnostics WHERE created_at<?1').bind(now-172800000).run().catch(()=>{});
  return status==='sent'?json({ok:true,status:'sent'}):json({ok:false,code:'unknown'},409);
}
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
