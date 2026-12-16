import {ribbonMotion} from './ribbon-motion.js?v=20261216continuous3';
// No paid document URLs or credentials in this module. Server is the authority.
export function initBoxes(tg,mode){
 const el=id=>document.getElementById(id),preview=mode==='boxes-preview',base='https://olga-wheel-api.dashamantsova13.workers.dev/boxes';
 let busy=false,choice=null,accepted=false,previewChoice=null,previewRibbon=null;
 const buttons=()=>[...document.querySelectorAll('.gift-choice')];
 function message(text){el('boxes-status').textContent=text;el('boxes-status').classList.toggle('hidden',!text)}
 function lock(value){buttons().forEach(b=>b.disabled=value)}
 async function post(path,extra={}){
  if(preview){if(path==='/choose')previewChoice=extra.choice;return{ok:true,access:true,choice:previewChoice,accepted:false,deliveryState:'ready'}}
  if(!tg?.initData)throw Error('auth');
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),30000);
  try{
   const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({initData:tg.initData,...extra}),credentials:'omit',redirect:'error',signal:control.signal});
   const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'server');return data;
  }finally{clearTimeout(timer)}
 }
 function showResult(data,from){
  choice=Number(data.choice);accepted=!!data.accepted;
  el('box-grid').classList.remove('opening-stage');
  el('gift-selection').classList.add('hidden');el('gift-result').classList.remove('hidden');
  el('forecast-cover').src='assets/forecast-cover-1.webp';el('forecast-cover').alt='Обложка выбранного годового прогноза';
  el('open-forecast').disabled=false;el('open-forecast').textContent='Открыть прогноз';
  el('box-retry').classList.add('hidden');message(accepted?'Запрос уже передан в бот. Нажми «Открыть прогноз», чтобы вернуться в чат.':'');
  if(['sending','uncertain'].includes(data.deliveryState))message('Проверь сообщения в боте. Если файл не пришёл, напиши Ольге — мы поможем получить твой прогноз.');
  window.scrollTo({top:0,behavior:'auto'});
  if(from&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
   const cover=el('forecast-cover'),to=cover.getBoundingClientRect();
   const move=cover.animate([{transform:`translate(${from.left-to.left}px,${from.top-to.top}px) scale(${from.width/to.width},${from.height/to.height})`},{transform:'translate(0,0) scale(1)'}],{duration:520,easing:'cubic-bezier(.22,.61,.36,1)',fill:'both'});
   move.finished.then(()=>move.cancel()).catch(()=>{});
  }
 }
 function accessError(error){
  el('box-grid').classList.add('hidden');el('box-retry').classList.remove('hidden');
  if(error.message==='auth')message('Открой подарок по кнопке в Telegram-боте.');
  else message('Пока не удалось открыть подарок. Попробуй ещё раз чуть позже или вернись в бот.');
 }
 async function loadAccess(){
  if(busy)return;busy=true;el('box-retry').classList.add('hidden');message('');
  if(!choice){el('box-grid').classList.remove('hidden');lock(true)}
  try{
   const data=await post('/status');
   if(data.choice)showResult(data);
   else{choice=null;el('gift-result').classList.add('hidden');el('gift-selection').classList.remove('hidden');el('box-grid').classList.remove('hidden');lock(false);message('')}
  }catch(e){accessError(e)}finally{busy=false}
 }
 async function pickBox(i){
  if(busy||choice)return;busy=true;
  const pressed=buttons().find(b=>Number(b.dataset.box)===i);
  const startTransform=getComputedStyle(pressed).transform;
  lock(true);message('');
  try{
   const data=await post('/choose',{choice:i});choice=Number(data.choice);
   const selected=buttons().find(b=>Number(b.dataset.box)===choice);
   selected.querySelector('.gift-emerging-cover').src='assets/forecast-cover-1.webp';
   el('forecast-cover').src='assets/forecast-cover-1.webp';
   await Promise.all([...selected.querySelectorAll('img'),el('forecast-cover')].map(img=>img.decode?.().catch(()=>{})));
   prepareOpening(selected,startTransform);
   const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
   const ribbon=reduced?null:ribbonMotion(selected);
   await new Promise(requestAnimationFrame);
   el('box-grid').classList.add('opening-stage');selected.classList.add('opening');
   tg?.HapticFeedback?.impactOccurred?.('light');
   ribbon?.start();
   const cover=selected.querySelector('.gift-emerging-cover');
   const animation=cover.getAnimations().find(a=>a.animationName==='cover-emerge');
   try{if(!reduced&&animation)await animation.finished;else await new Promise(resolve=>setTimeout(resolve,reduced?160:3200))}finally{ribbon?.stop()}
   showResult(data,reduced?null:cover.getBoundingClientRect());
  }catch(e){
   message('Выбор пока не удалось подтвердить. Нажми «Повторить», чтобы проверить сохранённый результат.');el('box-retry').classList.remove('hidden');
  }finally{busy=false}
 }
 function prepareOpening(selected,startTransform){
  const grid=el('box-grid');
  selected.style.setProperty('--gift-start',startTransform&&startTransform!=='none'?startTransform:(getComputedStyle(selected).transform==='none'?'translate(0,0)':getComputedStyle(selected).transform));
  selected.style.setProperty('--gift-x',((grid.clientWidth-selected.offsetWidth)/2-selected.offsetLeft)+'px');
  selected.style.setProperty('--gift-y',(45-selected.offsetTop)+'px');
 }
 async function deliver(){
  if(busy||!choice)return;
  if(preview){message('Чтобы забрать свой прогноз, открой подарок из Telegram-бота.');return}
  if(accepted){tg?.close?.();return}
  busy=true;el('open-forecast').disabled=true;message('Отправляем твой прогноз в чат…');
  try{
   const data=await post('/deliver');
   if(!data.accepted)throw Error('server');accepted=true;message('Готово! Открываем прогноз в боте.');tg?.close?.();
  }catch(e){
   if(e.message==='delivery-retry')message('Пока не удалось открыть прогноз. Попробуй нажать «Открыть прогноз» ещё раз чуть позже.');
   else if(e.message==='delivery-uncertain'||e.message==='delivery-pending')message('Проверь сообщения в боте. Если файл не пришёл, напиши Ольге — мы поможем получить твой прогноз.');
   else{
    try{const state=await post('/status');if(state.accepted){accepted=true;message('Запрос уже передан в бот.');tg?.close?.();return}}catch{}
    message('Не удалось подтвердить отправку. Проверь сообщения в боте и попробуй ещё раз чуть позже.');
   }
  }finally{busy=false;el('open-forecast').disabled=false}
 }
 for(let i=1;i<=3;i++){
  const b=document.createElement('button');b.type='button';b.className='gift-choice';b.dataset.box=String(i);b.disabled=true;b.setAttribute('aria-label','Открыть коробочку '+i);
  b.innerHTML='<span class="gift-physical"><img class="gift-base" src="assets/gift-base.webp" alt=""/><span class="gift-glow"></span><img class="gift-emerging-cover" alt=""/><img class="gift-lid" src="assets/gift-lid.webp" alt=""/><img class="gift-bow" src="assets/gift-bow-silver.webp" alt=""/><span class="gift-reflection"><img src="assets/gift-base.webp" alt=""/><img class="ref-bow" src="assets/gift-bow-silver.webp" alt=""/></span></span>';
  b.addEventListener('pointerdown',()=>{if(!busy)b.classList.add('pressing')});
  for(const event of ['pointerup','pointerleave','pointercancel'])b.addEventListener(event,()=>b.classList.remove('pressing'));
  b.addEventListener('click',()=>pickBox(i));el('box-grid').appendChild(b);
 }
 el('box-retry').addEventListener('click',loadAccess);el('open-forecast').addEventListener('click',deliver);
 // Preview-only animation scrubber, no server calls or entitlement changes.
 if(preview)window.addEventListener('message',event=>{
  if(event.origin!==new URL(document.baseURI).origin||event.data?.type!=='gift-preview-frame')return;
  previewRibbon?.stop();
  const ms=Number(event.data.ms);if(![0,600,1200,1800,2300,3000,3500].includes(ms))return;
  if(ms===3500){showResult({choice:1,accepted:false});return}
  el('gift-result').classList.add('hidden');el('gift-selection').classList.remove('hidden');el('box-grid').classList.remove('hidden');
  const b=buttons()[0];b.querySelector('.gift-emerging-cover').src='assets/forecast-cover-1.webp';
  b.classList.remove('opening');b.style.animation='none';prepareOpening(b);b.style.animation='';
  el('box-grid').classList.add('opening-stage');b.classList.add('opening');
  previewRibbon=ribbonMotion(b);previewRibbon.draw(ms);
  for(const node of [b,...b.querySelectorAll('*')]){node.style.animationPlayState='';node.style.animationDelay='';const delay=parseFloat(getComputedStyle(node).animationDelay)||0;node.style.animationPlayState='paused';node.style.animationDelay=(delay-ms/1000)+'s'}
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy)loadAccess()});
 loadAccess();
}
