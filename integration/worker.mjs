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