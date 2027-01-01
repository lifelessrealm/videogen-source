'use strict';
// Disposable timeline previews. Keep decoded originals and thumbnail data out
// of edit history, and share a request across split clips and panel remounts.
window.TimelineMedia=(()=>{
 const durations=new Map(),pending=new Map(),views=new WeakMap();
 const caches={film:new Map(),frame:new Map(),wave:new Map()};
 const limits={film:8,frame:36,wave:12};
 const queues={film:Promise.resolve(),frame:Promise.resolve(),wave:Promise.resolve()};
 const local=/^\/(?:asset\/[0-9a-f]{32}\.[a-z0-9]{2,4}|media\/[0-9a-f]{24})$/;

 function remember(cache,key,value,limit){
  cache.delete(key);cache.set(key,value);
  if(cache.size>limit)cache.delete(cache.keys().next().value)
 }
 function metadata(node,url,duration){
  const view=views.get(node);
  if(!node.isConnected||!duration||!view||view.duration===duration)return;
  view.duration=duration;
  node.dispatchEvent(new CustomEvent('timelinemetadata',{bubbles:true,detail:{url,duration}}))
 }
 function wait(source,event,signal,start){
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(fail,4500);
   function cleanup(){
    clearTimeout(timer);
    source.removeEventListener(event,done);
    source.removeEventListener('error',fail);
    signal.removeEventListener('abort',fail);
   }
   function done(){cleanup();resolve()}
   function fail(){cleanup();reject(Error('Preview unavailable'))}
   source.addEventListener(event,done);
   source.addEventListener('error',fail);
   signal.addEventListener('abort',fail);
   if(signal.aborted)return fail();
   try{start()}catch{fail()}
  })
 }
 function snapshot(source,w,h){
  const thumb=document.createElement('canvas'),scale=Math.min(288/w,180/h,1);
  thumb.width=Math.max(1,Math.round(w*scale));thumb.height=Math.max(1,Math.round(h*scale));
  thumb.getContext('2d').drawImage(source,0,0,thumb.width,thumb.height);
  return thumb
 }
 async function read({url,mode,image,start,targets,controller:{signal}}){
  if(image){
   const img=new Image();
   try{
    await wait(img,'load',signal,()=>img.src=url);
    return [snapshot(img,img.naturalWidth,img.naturalHeight)]
   }finally{img.removeAttribute('src')}
  }
  const audio=mode==='wave',p=document.createElement(audio?'audio':'video');
  p.preload='metadata';p.muted=true;p.playsInline=true;
  try{
   await wait(p,'loadedmetadata',signal,()=>p.src=url);
   const duration=p.duration;
   if(!Number.isFinite(duration)||duration<=0)return;
   // Another preview of the same source may have finished metadata first.
   remember(durations,url,duration,128);
   for(const node of targets)metadata(node,url,duration);
   if(audio){
    // The song player also enforces a byte cap before decoding PCM.
    if(duration>600||signal.aborted)return;
    const bins=await window.SongPlayer?.waveform(url,signal);
    if(bins?.length)return {duration,bins};
    return
   }
   const w=p.videoWidth,h=p.videoHeight;
   if(!w||!h||w*h>4096*2304)return;
   const frames=[],count=mode==='film'?7:1;
   for(let i=0;i<count;i++){
    const t=count===1?start:duration*(i+.5)/count;
    const target=Math.min(Math.max(.02,t),duration*.995);
    try{
     await wait(p,'seeked',signal,()=>p.currentTime=target);
     if(signal.aborted)return;
     frames.push(snapshot(p,w,h))
    }catch{break}
   }
   if(frames.length)return frames
  }finally{p.removeAttribute('src');p.load()}
 }

 function paintWave(svg,{bins,duration},item,w,h){
  const count=Math.min(4096,Math.max(1,Math.ceil(w/4)));
  const start=Math.max(0,item.trim||0)*bins.length/duration;
  const step=item.seconds*(item.speed||1)*bins.length/duration/count;
  let d='';
  for(let i=0;i<count;i++){
   let peak=0;
   const end=Math.min(bins.length,Math.ceil(start+(i+1)*step));
   for(let j=Math.floor(start+i*step);j<end;j++)peak=Math.max(peak,bins[j]);
   const height=Math.max(1,peak*(h-3));
   d+='M'+((i+.5)*w/count).toFixed(1)+' '+((h-height)/2).toFixed(1)+'v'+height.toFixed(1)
  }
  svg.setAttribute('viewBox','0 0 '+w+' '+h);
  svg.firstChild.setAttribute('d',d)
 }
 function paint(node){
  const {mode,item,data}=views.get(node),w=node.clientWidth,h=node.clientHeight;
  if(!node.isConnected||!data||!w||!h)return;
  if(mode==='wave')return paintWave(node,data,item,w,h);
  const count=mode==='film'?Math.min(10,Math.max(2,Math.round(w/(h*1.42)))):1;
  const scale=Math.min(2,devicePixelRatio,2048/w,320/h);
  node.width=Math.max(1,Math.round(w*scale));node.height=Math.max(1,Math.round(h*scale));
  const ctx=node.getContext('2d');
  for(let i=0;i<count;i++){
   const source=data[Math.round(i*(data.length-1)/Math.max(1,count-1))];
   const x=Math.round(i*node.width/count),width=Math.round((i+1)*node.width/count)-x;
   const ratio=Math.max(width/source.width,node.height/source.height);
   const sw=width/ratio,sh=node.height/ratio;
   ctx.drawImage(source,(source.width-sw)/2,(source.height-sh)/2,sw,sh,x,0,width,node.height)
  }
 }
 const observer=new ResizeObserver(entries=>{
  for(const {target:node} of entries){
   if(node.isConnected){paint(node);continue}
   observer.unobserve(node);
   const {key}=views.get(node),task=pending.get(key);
   if(task&&task.targets.delete(node)&&!task.targets.size){
    task.controller.abort();pending.delete(key)
   }
   views.delete(node)
  }
 });
 function request(node,key,mode,url,image,start){
  const cache=caches[mode];
  metadata(node,url,durations.get(url));
  if(cache.has(key)){
   views.get(node).data=cache.get(key);
   remember(cache,key,cache.get(key),limits[mode]);paint(node);
   return
  }
  if(pending.has(key)){pending.get(key).targets.add(node);return}
  const task={url,mode,image,start,controller:new AbortController(),targets:new Set([node])};
  pending.set(key,task);
  // One decoder per queue. Unsupported sources retain the ordinary clip label.
  queues[mode]=queues[mode].then(async()=>{
   if(task.controller.signal.aborted)return;
   for(const target of task.targets)if(!target.isConnected)task.targets.delete(target);
   if(!task.targets.size){pending.delete(key);return}
   let data;
   try{data=await read(task)}catch{}
   if(task.controller.signal.aborted)return;
   pending.delete(key);
   remember(cache,key,data,limits[mode]);
   for(const target of task.targets){
    if(!target.isConnected)continue;
    views.get(target).data=data;paint(target)
   }
  }).catch(()=>{})
 }
 function mount(mode,host,item,url,image){
  if(!local.test(url))return;
  const start=mode==='frame'&&!image?Number(item.trim)||0:0,key=mode+':'+url+':'+start;
  let node;
  if(mode==='wave'){
   const ns='http://www.w3.org/2000/svg';
   node=document.createElementNS(ns,'svg');
   node.setAttribute('viewBox','0 0 100 10');node.setAttribute('preserveAspectRatio','none');
   const path=document.createElementNS(ns,'path');
   path.setAttribute('d','M0 5h100');path.setAttribute('stroke','var(--tl-color,#48bdaa)');
   path.setAttribute('stroke-width','2');path.setAttribute('stroke-linecap','round');
   path.setAttribute('vector-effect','non-scaling-stroke');node.append(path)
  }else node=document.createElement('canvas');
  node.setAttribute('class','tl-media-'+mode);node.setAttribute('aria-hidden','true');
  Object.assign(node.style,{width:'100%',height:'100%',display:'block',pointerEvents:'none'});
  host.replaceChildren(node);
  views.set(node,{mode,key,item});
  queueMicrotask(()=>{
   if(!node.isConnected)return;
   observer.observe(node);request(node,key,mode,url,image,start)
  })
 }
 return {film:mount.bind(null,'film'),frame:mount.bind(null,'frame'),wave:mount.bind(null,'wave'),
  duration:url=>durations.get(url)}
})();
