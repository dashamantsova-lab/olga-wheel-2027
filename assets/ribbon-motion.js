// A single satin texture deforms continuously; no replacement images or cut halves.
const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t)};
export function ribbonMotion(gift){
 const image=gift.querySelector('.gift-bow');
 const canvas=document.createElement('canvas');canvas.className='gift-ribbon-motion';canvas.setAttribute('aria-hidden','true');
 const size=gift.offsetWidth,ratio=Math.min(window.devicePixelRatio||1,2);
 canvas.width=Math.ceil(size*1.8*ratio);canvas.height=Math.ceil(size*1.7*ratio);
 const context=canvas.getContext('2d',{alpha:true});
 if(!context)return{draw(){},stop(){}};
 gift.querySelector('.gift-physical').appendChild(canvas);
 const sourceW=image.naturalWidth,sourceH=image.naturalHeight;
 function draw(ms){
  context.setTransform(ratio,0,0,ratio,0,0);context.clearRect(0,0,size*1.8,size*1.7);context.translate(size*.4,size*.2);
  const loosen=smooth((ms-400)/1250),slip=smooth((ms-1500)/700);
  context.globalAlpha=1-smooth((ms-2050)/150);
  if(ms>=2200)return;
  const width=size*.85,height=width*sourceH/sourceW;
  const point=(u,v)=>({x:size*.03+u*width+(u-.5)*width*.25*loosen+slip*size*.42,
   y:size*.09+v*height*(1-.82*loosen)+size*.09*loosen+Math.sin(u*Math.PI*2-.5+slip*.7)*size*.075*loosen+slip*size*.36});
  // Thin connected mesh strips preserve the silver fabric's highlights throughout.
  for(let column=0;column<20;column++){
   const u=column/20,w=(column+1)/20;
   const a=point(u,0),b=point(w,0),c=point(u,1),d=point(w,1);
   triangle([{x:u*sourceW,y:0},{x:w*sourceW,y:0},{x:u*sourceW,y:sourceH}],[a,b,c]);
   triangle([{x:w*sourceW,y:0},{x:w*sourceW,y:sourceH},{x:u*sourceW,y:sourceH}],[b,d,c]);
  }
 }
 function triangle(s,d){
  const [p,q,r]=s,[a,b,c]=d,det=p.x*(q.y-r.y)+q.x*(r.y-p.y)+r.x*(p.y-q.y);
  const coefficient=k=>[(a[k]*(q.y-r.y)+b[k]*(r.y-p.y)+c[k]*(p.y-q.y))/det,
   (a[k]*(r.x-q.x)+b[k]*(p.x-r.x)+c[k]*(q.x-p.x))/det,
   (a[k]*(q.x*r.y-r.x*q.y)+b[k]*(r.x*p.y-p.x*r.y)+c[k]*(p.x*q.y-q.x*p.y))/det];
  const x=coefficient('x'),y=coefficient('y');
  context.save();context.beginPath();const center={x:(a.x+b.x+c.x)/3,y:(a.y+b.y+c.y)/3};
  const expanded=[a,b,c].map(p=>{const dx=p.x-center.x,dy=p.y-center.y,k=.35/Math.max(1,Math.hypot(dx,dy));return{x:p.x+dx*k,y:p.y+dy*k}});
  context.moveTo(expanded[0].x,expanded[0].y);context.lineTo(expanded[1].x,expanded[1].y);context.lineTo(expanded[2].x,expanded[2].y);context.closePath();context.clip();
  context.transform(x[0],y[0],x[1],y[1],x[2],y[2]);context.drawImage(image,0,0);context.restore();
 }
 let frame=0,start;
 function tick(now){start??=now;const ms=now-start;draw(ms);if(ms<2200)frame=requestAnimationFrame(tick)}
 draw(0);
 return{draw,start(){frame=requestAnimationFrame(tick)},stop(){cancelAnimationFrame(frame);canvas.remove()}};
}
