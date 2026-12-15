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
  return {userId: String(user.id), hash, expires: (date + MAX_AGE) * 1000};
}
export default {
  async fetch(request, env) {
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
    if (env.INTEGRATION_ENABLED !== 'true' || !env.TELEGRAM_BOT_TOKEN || !env.LEADCONVERTER_API_TOKEN || !/^\d+$/.test(env.LC_CHANNEL_ID || '') || !/^\d+$/.test(env.LC_STAGE_ID || '') || !env.PURCHASE_GUARD) return reply({ok:false,code:'unavailable'},503);
    let auth;
    try {auth = await validateInitData(body.initData,env.TELEGRAM_BOT_TOKEN);} catch {return reply({ok:false,code:'auth'},401);}
    if (env.TEST_TELEGRAM_USER_ID && env.TEST_TELEGRAM_USER_ID !== auth.userId) return reply({ok:false,code:'test_only'},403);
    try {
      const id=env.PURCHASE_GUARD.idFromName(`${env.LC_CHANNEL_ID}:${env.LC_STAGE_ID}:${auth.userId}`);
      const result=await env.PURCHASE_GUARD.get(id).fetch('https://guard/purchase',{method:'POST',body:JSON.stringify(auth)});
      return new Response(result.body,{status:result.status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
    } catch {return reply({ok:false,code:'unavailable'},503);}
  }
};
// A single Durable Object serializes claims per subscriber and target stage.
// A persisted claim is written BEFORE the API call. Unknown delivery is never retried.
export class PurchaseGuard {
  constructor(ctx,env) {this.ctx=ctx;this.env=env;}
  async fetch(request) {
    const auth = await request.json(); const now=Date.now();
    const claim=await this.ctx.storage.transaction(async tx => {
      const state = await tx.get('state') || {sessions:{},lastSuccess:0,blockedUntil:0};
      for (const [key,item] of Object.entries(state.sessions)) if (item.expires < now) delete state.sessions[key];
      const previous=state.sessions[auth.hash];
      if(previous) return {status:previous.status};
      if(state.blockedUntil > now) return {status:'unknown'};
      if(state.lastSuccess > now - 120000) return {status:'cooldown'};
      state.sessions[auth.hash]={status:'pending',expires:auth.expires};
      state.blockedUntil=now+3600000;
      await tx.put('state',state); return {status:'claimed'};
    });
    if (claim.status === 'sent') return json({ok:true,status:'sent',duplicate:true});
    if (claim.status !== 'claimed') return json({ok:false,code:claim.status},409);
    let status='unknown';
    try {
      const body = new URLSearchParams({user_id:auth.userId,channel_id:this.env.LC_CHANNEL_ID,bot_stage_id:this.env.LC_STAGE_ID});
      if(this.env.LEADCONVERTER_SECRET) body.set('secret',this.env.LEADCONVERTER_SECRET);
      const response=await fetch(`https://leadconverter.ru/api/v1/${encodeURIComponent(this.env.LEADCONVERTER_API_TOKEN)}/bot.startFromStage`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,redirect:'error',signal:AbortSignal.timeout(12000)});
      // The stage endpoint documents HTTP 200 with an empty body; bot.start also documents "ok".
      // No arbitrary 2xx or undocumented JSON response is treated as successful delivery.
      const text=(await response.text()).trim();
      if(response.status===200 && ['', 'ok', '"ok"'].includes(text)) status='sent';
    } catch { /* Never log the request URL, token, initData or upstream exception. */ }
    await this.ctx.storage.transaction(async tx => {
      const state=await tx.get('state');
      state.sessions[auth.hash]={status,expires:auth.expires};
      if(status==='sent'){state.lastSuccess=Date.now();state.blockedUntil=0;}
      await tx.put('state',state);
    });
    return status==='sent' ? json({ok:true,status:'sent'}) : json({ok:false,code:'unknown'},409);
  }
}
