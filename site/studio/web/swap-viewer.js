'use strict';
// Local before/after preview. The original video owns the clock and audio when available.
window.SwapViewer=(()=>{
 const mounted=new WeakMap();
 const videoName=/\.(?:mp4|m4v|mov|webm|mkv|avi)(?:[?#]|$)/i;
 const clamp=(value,min,max)=>Math.max(min,Math.min(value,max));
 const icons={
  zoom:'M9 4H5v4m10-4h4v4M5 16v4h4m10-4v4h-4M10 12h4m-2-2v4',
  move:'M9 8l-4 4 4 4m6-8 4 4-4 4',
  image:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2m-2 12 6-6 5 5 3-3 4 4M15 8h.1',
  play:'M6 4l13 8-13 8Z',pause:'M6 5h4v14H6zM14 5h4v14h-4z',
  back:'M5 5v14M19 5 8 12l11 7Z',next:'M19 5v14M5 5l11 7-11 7Z',
  sound:'M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12',
  muted:'M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6'
 };
 function element(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node
 }
 function glyph(name){
  const node=element('i');
  node.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="'+
   (['play','pause'].includes(name)?'currentColor':'none')+'" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[name]+'"/></svg>';
  return node
 }
 function label(node,text){
  node.title=text;node.setAttribute('aria-label',text)
 }
 function button(cls,title,content,click){
  const node=element('button',cls);node.type='button';label(node,title);
  node.append(content);node.onclick=click;
  return node
 }
 function range(cls,title,max,value){
  const node=element('input',cls);node.type='range';node.min='0';node.max=max;
  node.step='.01';node.value=value;label(node,title);return node
 }
 function clock(seconds){
  const s=Math.max(0,Math.floor(seconds||0));
  return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')
 }
 function media(item){
  if(!item||typeof item.url!=='string'||!item.url)return null;
  let url;
  try{url=new URL(item.url,location.href)}catch{return null}
  if(url.origin!==location.origin||!['blob:','http:','https:'].includes(url.protocol)||url.username||url.password)return null;
  return {url:url.href,name:String(item.name||''),video:videoName.test(item.name)||videoName.test(url.pathname)}
 }
 function release(node){
  if(!node)return;
  node.onloadedmetadata=node.onloadeddata=node.onseeked=node.onended=node.ontimeupdate=node.onpause=node.onerror=node.onload=null;
  if(node.tagName==='VIDEO'){node.pause();node.removeAttribute('src');node.load()}
  else node.removeAttribute('src');
  node.remove()
 }

 // A detached, muted decoder samples the file without moving either preview playhead.
 function sampleStrip(item,row){
  const video=element('video'),cells=[];
  const count=clamp(Math.round((row.clientWidth||550)/54),5,24);
  let index=0,timer,started=false,closed=false;
  for(let n=0;n<count;n++){
   const canvas=element('canvas');canvas.width=112;canvas.height=80;
   cells.push(canvas)
  }
  row.replaceChildren(...cells);
  function close(){
   if(closed)return;
   closed=true;clearTimeout(timer);release(video)
  }
  function seek(){
   if(closed)return;
   if(index>=count)return close();
   clearTimeout(timer);timer=setTimeout(close,5500);
   try{video.currentTime=video.duration*(index+.5)/count}catch{close()}
  }
  video.playsInline=true;video.muted=true;video.preload='auto';
  video.onloadeddata=()=>{
   if(started||closed||!Number.isFinite(video.duration)||video.duration<=0)return;
   started=true;seek()
  };
  video.onseeked=()=>{
   if(closed||!started||video.seeking||index>=count)return;
   const canvas=cells[index++],w=video.videoWidth,h=video.videoHeight;
   if(!w||!h)return close();
   const scale=Math.max(canvas.width/w,canvas.height/h);
   try{
    canvas.getContext('2d').drawImage(video,(canvas.width-w*scale)/2,(canvas.height-h*scale)/2,w*scale,h*scale);
    canvas.classList.add('sv-sampled')
   }catch{return close()}
   seek()
  };
  video.onerror=close;timer=setTimeout(close,8000);video.src=item.url;
  return close
 }

 function mount(container){
  if(mounted.has(container))return mounted.get(container);
  const root=element('section','sv-root'),header=element('div','sv-header');
  const modes=element('div','sv-modes');
  modes.setAttribute('role','group');modes.setAttribute('aria-label','Preview mode');
  const tabs=['Original','Split','Swap'].map((name,i)=>button('sv-tab',name,name,()=>{mode=i;render()}));
  modes.append(...tabs);
  const zoom=button('sv-zoom','Zoom in',glyph('zoom'),()=>magnify(scale===1?2:scale===2?3:1));
  header.append(element('strong','','Preview'),modes,zoom);
  const stage=element('div','sv-stage'),layers=[element('div','sv-layer'),element('div','sv-layer')];
  stage.setAttribute('role','group');
  const left=element('span','sv-badge sv-left','Original'),right=element('span','sv-badge sv-right','Swap');
  const wipe=element('div','sv-wipe'),knob=element('span','sv-knob'),divider=range('sv-divider','Original visible',100,50);
  knob.append(glyph('move'));wipe.append(divider,knob);
  const empty=element('div','sv-empty');
  const hint=element('strong'),desc=element('span');
  const upload=button('sv-upload','Choose a photo or video','Choose photo or video',()=>document.getElementById('faces-source')?.click());
  const picture=glyph('image');
  empty.append(picture,hint,desc,upload);
  const note=element('span','sv-note');note.setAttribute('role','status');
  stage.append(...layers,left,right,wipe,empty,note);

  const player=element('div','sv-player'),strip=element('div','sv-strip'),frames=element('div','sv-frames');
  frames.setAttribute('aria-hidden','true');
  const seek=range('sv-seek','Seek preview',1,0),marker=element('span','sv-marker');
  strip.append(frames,marker,seek);
  const controls=element('div','sv-controls');
  const play=button('sv-play','Play',glyph('play'),toggle);
  const back=button('sv-step','Back one second',glyph('back'),()=>jump(time()-1));
  const next=button('sv-step','Forward one second',glyph('next'),()=>jump(time()+1));
  const readout=element('span','sv-time'),elapsed=element('b'),length=element('span');
  readout.append(elapsed,length);
  const sound=button('sv-audio','Mute',glyph('sound'),()=>{muted=!muted;volume()});
  controls.append(play,back,readout,next,sound);
  player.append(strip,controls);root.append(header,stage,player);
  container.replaceChildren(root);
  // Pure transport gestures shouldn't trigger the workspace's draft autosave.
  root.addEventListener('click',event=>event.stopPropagation());
  root.addEventListener('input',event=>event.stopPropagation());

  let visible=false,onscreen=true,playing=false,muted=false,mode=1,actual=1;
  let items=[null,null],primary=null,secondary=null,request=0,raf=0,stripJob=null,sampled=null;
  let scale=1,x=0,y=0,drag=null;
  const ready=i=>items[i]?.ready;
  const time=()=>primary?.node.currentTime||0;
  const duration=()=>primary?.node.duration||0;
  function magnify(value){
   scale=value;
   if(scale===1)x=y=0;
   zoom.replaceChildren(scale===1?glyph('zoom'):scale+'×');
   label(zoom,scale===3?'Reset zoom':'Zoom to '+(scale+1)+'×');
   stage.classList.toggle('sv-zoomed',scale>1);
   pan(x,y)
  }
  function pan(dx,dy){
   const node=items[actual===2?1:0]?.node,iw=node?.videoWidth||node?.naturalWidth,ih=node?.videoHeight||node?.naturalHeight;
   const sw=stage.clientWidth,sh=stage.clientHeight;
   const fit=iw&&ih?Math.min(sw/iw,sh/ih)*scale:0;
   const w=fit?Math.max(0,(iw*fit-sw)/2):0,h=fit?Math.max(0,(ih*fit-sh)/2):0;
   x=clamp(dx,-w,w);y=clamp(dy,-h,h);
   stage.style.setProperty('--sv-transform','translate('+x+'px,'+y+'px) scale('+scale+')')
  }
  function split(value){
   divider.value=clamp(value,0,100);
   stage.style.setProperty('--sv-split',divider.value+'%');
   divider.setAttribute('aria-valuetext',Math.round(+divider.value)+'% original');
   const px=stage.clientWidth*divider.value/100;
   left.hidden=actual===2||(actual===1&&px<90);
   right.hidden=actual===0||(actual===1&&stage.clientWidth-px<76)
  }
  divider.step='1';divider.oninput=()=>split(+divider.value);
  const resize=new ResizeObserver(()=>{if(visible){pan(x,y);split(+divider.value)}});
  stage.onpointerdown=event=>{
   if(!visible||drag||event.button!==0||!empty.hidden)return;
   const bounds=stage.getBoundingClientRect();
   const slide=actual===1&&(scale===1||Math.abs(event.clientX-bounds.left-bounds.width*divider.value/100)<22);
   if(!slide&&scale===1)return;
   drag={id:event.pointerId,slide,dx:event.clientX-x,dy:event.clientY-y};
   stage.setPointerCapture(event.pointerId);stage.classList.add('sv-moving');
   stage.onpointermove(event);event.preventDefault()
  };
  stage.onpointermove=event=>{
   if(!drag||event.pointerId!==drag.id)return;
   if(!drag.slide)return pan(event.clientX-drag.dx,event.clientY-drag.dy);
   const b=stage.getBoundingClientRect();
   if(b.width)split(100*(event.clientX-b.left)/b.width)
  };
  stage.onlostpointercapture=()=>{drag=null;stage.classList.remove('sv-moving')};
  stage.ondblclick=event=>{if(empty.hidden&&!event.target.closest('.sv-wipe'))magnify(scale===1?2:1)};
  stage.onkeydown=e=>{
   if(e.target!==stage)return;
   if(e.key==='Escape'&&scale!==1)magnify(1);
   else if(e.key===' '&&primary)toggle();
   else if(scale!==1&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    pan(x+({ArrowLeft:24,ArrowRight:-24}[e.key]||0),y+({ArrowUp:24,ArrowDown:-24}[e.key]||0))
   }else return;
   e.preventDefault();e.stopPropagation()
  };

  function volume(){
   if(!primary)return;
   if(secondary)secondary.node.muted=true;
   const node=primary.node;
   node.muted=muted;
   const silent=node.audioTracks?.length===0;
   const name=primary===items[0]?'Original audio':'Swap audio';
   sound.disabled=silent;
   label(sound,silent?'No audio track':(muted?'Unmute ':'Mute ')+name.toLowerCase());
   sound.replaceChildren(glyph(muted||silent?'muted':'sound'),element('span','',silent?'No audio':name))
  }
  function position(){
   if(!primary)return;
   const d=duration(),t=time();
   seek.max=d;seek.value=t;
   seek.setAttribute('aria-valuetext',clock(t)+' of '+clock(d));
   const value=clamp(t/d*100,0,100);
   strip.style.setProperty('--sv-time',value+'%');
   elapsed.textContent=clock(t);length.textContent=' / '+clock(d)
  }
  function follow(force=false){
   if(!secondary||!primary)return;
   const node=secondary.node;
   const at=Math.min(time(),node.duration);
   if(force||(!node.seeking&&Math.abs(node.currentTime-at)>.075)){
    if(Math.abs(node.currentTime-at)>.008)node.currentTime=at
   }
  }
  function jump(seconds){
   if(!primary)return;
   primary.node.currentTime=clamp(seconds,0,duration());
   follow(true);position()
  }
  seek.oninput=()=>jump(+seek.value);
  function pausedIcon(){
   const title=playing?'Pause':'Play';
   label(play,title);play.replaceChildren(glyph(title.toLowerCase()))
  }
  function pause(){
   request++;cancelAnimationFrame(raf);
   playing=false;
   for(const item of items)if(item?.video)item.node.pause();
   follow(true);position();pausedIcon()
  }
  function tick(){
   if(!playing)return;
   position();follow();raf=requestAnimationFrame(tick)
  }
  async function toggle(){
   if(playing)return pause();
   if(!primary||!visible||document.hidden||!onscreen)return;
   for(const node of document.querySelectorAll('#create video,#create audio,dialog[open] video,dialog[open] audio')){
    if(!root.contains(node)&&!node.paused)node.pause()
   }
   if(primary.node.ended||time()>=duration())jump(0);
   const id=++request;
   note.hidden=true;playing=true;pausedIcon();volume();follow(true);tick();
   try{
    const plays=[primary.node.play()];
    if(secondary)plays.push(secondary.node.play());
    await Promise.all(plays)
   }catch{
    if(id!==request||!visible)return;
    pause();note.textContent='Unable to play this clip here.';note.hidden=false
   }
  }
  function stopSampling(){
   stripJob?.();stripJob=null;sampled=null
  }
  function samples(){
   if(!visible||!onscreen||document.hidden||!primary||sampled===primary)return;
   stopSampling();sampled=primary;
   stripJob=sampleStrip(primary,frames)
  }
  function suspension(){
   if(!visible)return;
   if(document.hidden||!onscreen){pause();stopSampling()}
   else samples()
  }
  function otherPlayback(e){
   if(visible&&playing&&e.target instanceof HTMLMediaElement&&!root.contains(e.target))pause()
  }
  const intersection=new IntersectionObserver(entries=>{
   if(!visible||!entries.length)return;
   onscreen=entries.at(-1).isIntersecting;suspension()
  });
  // Use settings, reset and project restore can replace the entire host.
  // Global listeners and observers must not retain the discarded panel.
  function enter(){
   visible=true;root.hidden=false;onscreen=true;
   document.addEventListener('visibilitychange',suspension);
   document.addEventListener('play',otherPlayback,true);
   resize.observe(stage);intersection.observe(root)
  }

  function render(){
   const both=ready(0)&&ready(1)&&items[0].video===items[1].video;
   actual=mode===1&&both?1:mode===2&&ready(1)?2:ready(0)?0:2;
   const selected=ready(actual===2?1:0)?items[actual===2?1:0]:null;
   const any=!!selected,loading=items.some(item=>item&&!item.failed&&!item.ready);
   const broken=items.some(item=>item?.failed);
   modes.hidden=!any;zoom.hidden=!any;
   tabs.forEach((tab,i)=>{
    tab.disabled=!(i===0?ready(0):i===1?both:ready(1));
    tab.setAttribute('aria-pressed',String(i===actual&&!tab.disabled))
   });
   stage.tabIndex=any?0:-1;
   stage.setAttribute('aria-label',any?(actual===1?'Compare original and swap':selected.name||'Preview'):'Preview');
   stage.classList.toggle('sv-comparing',actual===1);
   layers[0].hidden=!any||actual===2;layers[1].hidden=!any||actual===0;
   wipe.hidden=actual!==1;left.hidden=right.hidden=!any;
   if(any){split(+divider.value);pan(x,y)}
   empty.hidden=any;
   if(!any){
    hint.textContent=loading?'Opening preview…':broken?'Preview unavailable':'Start with an original';
    desc.textContent=loading?'':broken?'Check the file or try another format.':'Compare the original and the swap with a slider.';
    upload.hidden=loading
   }
   note.hidden=!any||loading||(!broken&&!!items[0]);
   if(!note.hidden)note.textContent=items[1]?.failed?'Swap preview unavailable':'Original unavailable';
   const master=both?items[0]:selected;
   const first=master?.video?master:null,second=first&&both?items[1]:null;
   if(first!==primary||second!==secondary){
    const t=time();
    pause();primary=first;secondary=second;
    if(primary){volume();jump(t)}
   }
   player.hidden=!primary;
   if(primary)samples();
   else{stopSampling();frames.replaceChildren()}
  }
  function attach(info,i){
   if(!info)return null;
   const node=element(info.video?'video':'img'),item={...info,node,ready:false,failed:false};
   node.draggable=false;node.setAttribute('aria-hidden','true');
   const changed=ok=>{
    if(!visible||items[i]!==item)return;
    item.failed=!ok;item.ready=ok;
    render()
   };
   if(info.video){
    node.muted=true;node.playsInline=true;node.preload='auto';node.disablePictureInPicture=true;
    node.onloadeddata=()=>changed(Number.isFinite(node.duration)&&node.duration>0&&node.videoWidth>0);
    node.onended=()=>{if(item===primary&&node.ended)pause()};
    node.onpause=()=>{if(playing&&item===primary&&node.paused)pause()};
    node.ontimeupdate=()=>{if(item===primary&&!playing)position()}
   }else{
    node.alt='';node.onload=()=>changed(node.naturalWidth>0)
   }
   node.onerror=()=>changed(false);
   layers[i].replaceChildren(node);node.src=info.url;
   return item
  }
  function sync({source,result}={}){
   const incoming=[media(source),media(result)];
   const same=(entry,i)=>entry?.url===items[i]?.url&&entry?.video===items[i]?.video;
   if(visible&&incoming.every(same))return;
   if(!visible)enter();
   const keepTime=same(incoming[0],0)&&items[0]?.video?time():0;
   pause();primary=secondary=null;
   mode=1;magnify(1);divider.value=50;
   for(let i=0;i<2;i++)if(!same(incoming[i],i)){
    release(items[i]?.node);items[i]=attach(incoming[i],i)
   }
   render();
   if(primary&&keepTime)jump(keepTime)
  }
  function leave(){
   if(!visible)return;
   visible=false;
   document.removeEventListener('visibilitychange',suspension);
   document.removeEventListener('play',otherPlayback,true);
   resize.disconnect();intersection.disconnect();intersection.takeRecords();
   if(drag&&stage.hasPointerCapture(drag.id))stage.releasePointerCapture(drag.id);
   drag=null;stage.classList.remove('sv-moving');
   root.hidden=true;pause();stopSampling();
   for(const item of items)release(item?.node);
   items=[null,null];primary=secondary=null;frames.replaceChildren()
  }
  root.hidden=true;
  const api={sync,leave};mounted.set(container,api);return api
 }
 return {mount}
})();
