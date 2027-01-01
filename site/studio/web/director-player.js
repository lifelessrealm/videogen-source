'use strict';
// Director previews approved local files only. The song (or the finished movie)
// is the master clock. A storyboard without audio runs on a silent clock.
window.DirectorPlayer=(()=>{
 const preferences=new WeakMap(),ratios={wide:'16:9',tall:'9:16',square:'1:1'};
 const icons={
  play:'M6 4l13 8-13 8Z',pause:'M6 5h4v14H6zM14 5h4v14h-4z',
  prev:'M5 5v14M19 5 8 12l11 7Z',next:'M19 5v14M5 5l11 7-11 7Z',
  mute:'M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6',
  lyrics:'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3Z M6 11h2m4 0h6M6 15h6m4 0h2',
  cue:'M6 5v14m12-14v14M3 8V5h6m6 0h6v3M3 16v3h6m6 0h6v-3M10 9l4 3-4 3Z'
 };
 const valid=t=>Number.isFinite(t)&&t>0;
 const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
 const local=item=>item&&/^(?:job\.[a-f0-9]{24}|[a-f0-9]{32}\.[a-z0-9]{2,4})$/.test(item.id)?assetURL(item.id):'';
 function symbol(name){
  if(!icons[name])return glyph(name);
  const i=el('i');
  i.innerHTML='<svg viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" fill="'+
   (name==='play'||name==='pause'?'currentColor':'none')+'" stroke-width="1.75"><path d="'+icons[name]+'"/></svg>';
  return i
 }
 function label(n,text){n.title=text;n.setAttribute('aria-label',text)}
 function control(key,name,title,fn,text){
  const n=button('',fn,'dsp-btn dsp-'+key);
  n.id='mv-'+key;n.type='button';label(n,title);
  if(name)n.append(symbol(name));
  if(text)n.append(el('span','',text));
  return n
 }
 function range(key){
  const n=el('input','dsp-slider');
  Object.assign(n,{type:'range',min:0,max:1,step:.001,value:0,id:'mv-'+key});
  n.setAttribute('aria-label','Seek music video preview');return n
 }
 function release(media){
  if(!media)return;
  media.onerror=media.onloadedmetadata=null;
  if(media instanceof HTMLMediaElement){media.pause();media.removeAttribute('src');media.load()}
  else media.removeAttribute('src');
  media.remove()
 }
 let decoding=Promise.resolve();
 function create({draft:d,index=0,final=false,onScene,onRatio,onFinal,onEdit,onStatus,placeholder}){
  const scenes=d.scenes,hasScenes=!!scenes.length,output=local(d.output),song=local(d.song);
  final=!!(final&&output);
  const settings=preferences.get(d)||{lyrics:false,muted:false};
  preferences.set(d,settings);
  const controller=new AbortController(),{signal}=controller;
  const view=el('section','dsp-view'),head=el('div','dsp-head'),ratio=el('div','dsp-ratios');
  view.setAttribute('aria-label','Music video preview');
  ratio.id='mv-ratio';ratio.setAttribute('role','group');ratio.setAttribute('aria-label','Frame shape');
  for(const [key,title] of Object.entries(ratios)){
   const b=control('ratio-'+key,'',title,()=>{
    if(key===d.ratio||final)return;
    onRatio(key);syncRatio();film.hidden=!d.output
   },title);
   b.dataset.ratio=key;b.disabled=final;ratio.append(b)
  }
  const lyrics=control('previewLyrics','lyrics','Show lyrics in preview only. Add subtitles in Timeline.',()=>{
   settings.lyrics=!settings.lyrics;updateLyrics()
  });
  const expand=control('expand','expand','Expand preview',()=>enlarge(!expanded));
  expand.setAttribute('aria-expanded','false');
  head.append(el('strong','',final?'Final cut':'Preview'),ratio,lyrics,expand);

  const stage=el('div','dsp-stage'),frame=el('div','dsp-frame'),line=el('span','dsp-lyrics');
  const note=el('span','dsp-note');
  note.setAttribute('role','status');line.hidden=note.hidden=true;
  frame.append(line);stage.append(frame,note);
  const controls=el('div','dsp-controls'),time=el('span','dsp-time'),elapsed=el('b'),total=el('span');
  time.append(elapsed,total);
  const prev=control('prev','prev','Previous scene',()=>step(-1)),next=control('next','next','Next scene',()=>step(1));
  const play=control('play','play','Play preview',()=>playing?pause():start());
  const sound=control('sound','volume','Mute',()=>{settings.muted=!settings.muted;volume()});
  const cue=control('listen','cue','Hear this scene only',()=>playing&&limit?pause():start(true),'Hear cue');
  const film=control('film','film',final?'Return to storyboard':'Preview final cut',()=>{
   pause();onFinal(!final)
  },final?'Storyboard':'Final cut');
  const edit=control('editScene','create','Edit scene',()=>{pause();enlarge(false);onEdit(current)},'Edit scene');
  controls.append(prev,play,next,time,sound,el('div','dsp-space'),cue,film,edit);
  prev.hidden=next.hidden=scenes.length<2;
  edit.hidden=final||!hasScenes;film.hidden=!output;
  const wave=el('div','dsp-wave'),waveform=el('div','dsp-plot');
  const seek=range('seek'),largeSeek=range('expandedSeek');
  largeSeek.hidden=true;
  waveform.setAttribute('aria-hidden','true');waveform.innerHTML='<svg><path/><path/></svg>';
  wave.append(waveform,seek);
  view.append(head,stage);
  if(hasScenes||song||final)view.append(largeSeek,controls);
  // Transport gestures are not project edits. Ratio changes are saved by onRatio.
  for(const n of [head,controls,wave,largeSeek])for(const event of ['input','click'])
   n.addEventListener(event,e=>e.stopPropagation());
  const main=final?el('video','dsp-media'):song?el('audio'):null;
  if(main){
   main.preload='metadata';main.playsInline=true;
   if(final){main.id='mv-finalVideo';frame.prepend(main)}
   else{main.hidden=true;main.id='mv-track';view.append(main)}
  }
  let current=final?0:(scenes[index]?index:0),position=scenes[current]?.at||0;
  let duration=hasScenes?d.duration||scenes.at(-1).at+scenes.at(-1).seconds:0;
  let started=0,playing=false,limit=0,request=0,raf=0,expanded=false,media=null,still=null,bins=null;
  let failed=false,clipBlocked=false;
  const silent=()=>!main||failed;
  const currentScene=()=>scenes[current]||null;
  function syncRatio(){
   frame.dataset.ratio=!hasScenes&&!final?'blank':d.ratio;
   for(const b of ratio.children)b.setAttribute('aria-pressed',String(b.dataset.ratio===d.ratio))
  }
  function enlarge(value){
   if(expanded===value)return;
   expanded=value;view.classList.toggle('dsp-expanded',expanded);
   label(expand,expanded?'Exit expanded preview':'Expand preview');
   expand.replaceChildren(symbol(expanded?'shrink':'expand'));
   expand.setAttribute('aria-expanded',String(expanded));largeSeek.hidden=!expanded;
   expand.focus({preventScroll:true})
  }
  view.addEventListener('keydown',event=>{
   if(!expanded)return;
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();enlarge(false)}
   if(event.key==='Tab'){
    const focusable=[...view.querySelectorAll('button:enabled,input:enabled')].filter(n=>n.offsetWidth);
    if(!focusable.length)return;
    if(event.target===focusable[event.shiftKey?0:focusable.length-1]){
     event.preventDefault();focusable[event.shiftKey?focusable.length-1:0].focus()
    }
   }
  });
  function message(value){note.textContent=value;note.hidden=!value}
  function volume(){
   sound.hidden=silent();cue.hidden=silent()||!hasScenes||final;
   if(silent())return;
   main.muted=settings.muted;
   sound.replaceChildren(symbol(settings.muted?'mute':'volume'));
   label(sound,settings.muted?'Unmute':'Mute')
  }
  function updateLyrics(){
   lyrics.disabled=!scenes.some(s=>s.cue.trim());
   lyrics.setAttribute('aria-pressed',String(!lyrics.disabled&&settings.lyrics));
   line.textContent=currentScene()?.cue.trim()||'';line.title=line.textContent;
   line.hidden=!settings.lyrics||!line.textContent
  }
  function updateText(){
   updateLyrics();
   if(still){const next=placeholder(currentScene(),current);still.replaceWith(next);still=next}
  }
  function showScene(){
   updateLyrics();
   if(final)return;
   if(still){still.remove();still=null}
   release(media);media=null;clipBlocked=false;
   const scene=currentScene(),item=scene?.takes[scene.pick],src=local(item);
   message(failed?'Soundtrack unavailable · silent preview':'');
   if(!src){
    still=placeholder(scene,current);frame.prepend(still);return
   }
   const picture=/\.(png|jpe?g|webp)$/i.test(item.name);
   media=el(picture?'img':'video','dsp-media');
   if(picture)media.alt=item.name;
   else{
    media.playsInline=true;media.muted=true;media.loop=true;media.preload='auto';
    media.onloadedmetadata=()=>syncClip(true)
   }
   media.onerror=()=>{
    message('Take unavailable · choose another preview');
    release(media);media=null;still=placeholder(scene,current);frame.prepend(still)
   };
   frame.prepend(media);media.src=src
  }
  // Compose uses cover fit, an 8% push-in for stills, and looped video.
  function syncClip(force=false){
   if(!media)return;
   const scene=currentScene(),t=Math.max(0,position-scene.at);
   if(media.tagName==='IMG'){
    media.style.transform='scale('+(1+.08*Math.min(1,t/scene.seconds))+')';return
   }
   if(!valid(media.duration))return;
   const target=t%media.duration;
   if((force||!media.seeking)&&Math.abs(media.currentTime-target)>(force ? .009 : .12))media.currentTime=target;
   if(playing&&media.paused&&!media.error&&!clipBlocked){
    const clip=media;
    clip.play().catch(error=>{
     if(media===clip&&error.name!=='AbortError'&&playing){
      clipBlocked=true;message('This take cannot play here. Try an MP4 preview.')
     }
    })
   }
  }
  function paintWave(){
   const w=waveform.clientWidth,h=waveform.clientHeight;
   if(!bins||!w||!h)return;
   const count=Math.min(bins.length,Math.ceil(w/4)),svg=waveform.firstChild;
   let path='';
   for(let i=0;i<count;i++){
    let peak=0;
    const end=Math.ceil((i+1)*bins.length/count);
    for(let j=Math.floor(i*bins.length/count);j<end;j++)peak=Math.max(peak,bins[j]);
    const height=Math.max(1,peak*(h-3));
    path+='M'+((i+.5)*w/count).toFixed(1)+' '+((h-height)/2).toFixed(1)+'v'+height.toFixed(1)
   }
   svg.setAttribute('viewBox','0 0 '+w+' '+h);
   for(const p of svg.children)p.setAttribute('d',path);
   waveform.classList.add('dsp-samples')
  }
  const observer=new ResizeObserver(paintWave);
  observer.observe(waveform);
  function seekBounds(){
   play.disabled=!valid(duration)||(final&&failed);
   for(const input of [seek,largeSeek]){input.max=duration||1;input.disabled=play.disabled}
   wave.classList.toggle('dsp-idle',play.disabled);
   total.textContent=' / '+(duration?clock(duration):'–:––');
   display()
  }
  function display(){
   const stamp=clock(position);
   if(elapsed.textContent!==stamp)elapsed.textContent=stamp;
   const percent=duration?position*100/duration:0;
   waveform.style.setProperty('--dsp-progress',percent+'%');
   for(const input of [seek,largeSeek]){
    input.value=position;
    input.setAttribute('aria-valuetext',stamp+' of '+clock(duration))
   }
  }
  function update(t,notify=true,force=false){
   position=Math.max(0,Math.min(duration,t));
   if(hasScenes){
    let i=0;
    while(i+1<scenes.length&&scenes[i+1].at<=position)i++;
    if(i!==current){
     current=i;showScene();
     if(notify)onScene(current)
    }
   }
   syncClip(force);display()
  }
  function seekTo(t,notify=true){
   if(limit){limit=0;buttons()}
   started=performance.now()-t*1000;
   if(!silent())main.currentTime=t;
   update(t,notify,true)
  }
  function seekScene(i){
   if(!scenes[i])return;
   pause();seekTo(scenes[i].at,false)
  }
  function step(dir){
   pause();seekTo(scenes[(current+dir+scenes.length)%scenes.length].at)
  }
  seek.oninput=largeSeek.oninput=e=>seekTo(+e.target.value);
  // Millisecond pointer precision with practical keyboard steps.
  seek.onkeydown=largeSeek.onkeydown=e=>{
   const direction={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1}[e.key];
   if(!direction)return;
   e.preventDefault();seekTo(Math.min(duration,Math.max(0,position+direction*(e.shiftKey?5:1))))
  };
  function buttons(){
   play.replaceChildren(symbol(playing?'pause':'play'));
   label(play,playing?'Pause preview':silent()?'Play silent preview':'Play preview');
   play.setAttribute('aria-pressed',String(playing));
   cue.setAttribute('aria-pressed',String(playing&&!!limit))
  }
  function pause(){
   ++request;playing=false;limit=0;cancelAnimationFrame(raf);
   main?.pause();media?.pause?.();buttons()
  }
  function tick(){
   if(!playing||signal.aborted)return;
   const t=silent()?(performance.now()-started)/1000:main.currentTime;
   if(limit&&t>=limit){const at=currentScene().at;pause();seekTo(at);return}
   if(t>=duration){pause();update(duration);return}
   update(t);if(playing)raf=requestAnimationFrame(tick)
  }
  async function start(once=false){
   if(play.disabled)return;
   pause();clipBlocked=false;
   if(once){const s=currentScene();seekTo(s.at);limit=s.at+s.seconds}
   else if(position>=duration-.01)seekTo(0);
   const id=++request;
   for(const item of document.querySelectorAll('audio,video'))if(!item.paused)item.pause();
   playing=true;buttons();
   try{
    if(!silent())await main.play();
    if(signal.aborted||id!==request)return;
    started=performance.now()-position*1000;tick()
   }catch(error){
    if(signal.aborted||id!==request)return;
    pause();
    if(error.name!=='AbortError')onStatus('Unable to play this file. Try another local take.',true)
   }
  }
  syncRatio();volume();showScene();syncClip(true);seekBounds();buttons();
  if(main){
   main.addEventListener('loadedmetadata',()=>{
    if(valid(main.duration)&&(final||!hasScenes))duration=main.duration;
    if(position>0)main.currentTime=position;
    seekBounds();
    if(!song||!valid(main.duration)||main.duration>360)return;
    decoding=decoding.then(()=>!signal.aborted&&window.SongPlayer?.waveform(song,signal)).then(data=>{
     if(data&&!signal.aborted){bins=data;paintWave()}
    }).catch(()=>{})
   },{signal});
   main.addEventListener('error',()=>{
    failed=true;pause();volume();seekBounds();
    message(final?'Final cut unavailable. Return to the storyboard.':hasScenes?'Soundtrack unavailable · silent preview':'Unable to preview this track. Try WAV.')
   },{signal});
   main.addEventListener('ended',()=>{
    if(!playing)return;
    const end=limit?currentScene().at:duration;
    pause();seekTo(end)
   },{signal});
   main.addEventListener('pause',()=>{if(playing&&main.paused&&!main.ended)pause()},{signal});
   main.src=final?output:song
  }
  document.addEventListener('play',e=>{
   if(playing&&e.target!==main&&e.target!==media&&e.target instanceof HTMLMediaElement&&!e.target.paused)pause()
  },{capture:true,signal});
  return {view,wave,seekScene,pause,updateText,destroy(){
   controller.abort();observer.disconnect();pause();release(media);release(main)
  }}
 }
 return {create}
})();
