'use strict';
// Vocal Studio uses one transport per strip. Only one strip may be playing,
// including while a comparison is waiting for the next take's metadata.
window.VocalAudio=(()=>{
 const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
 const node=(tag,cls)=>{const n=document.createElement(tag);n.className=cls;return n};
 let decoding=Promise.resolve();
 function localURL(item){
  if(!item?.url)return '';
  try{
   const u=new URL(item.url,location.href);
   if(u.origin!==location.origin||u.username||u.password)return '';
   if(u.protocol==='blob:'||/^https?:$/.test(u.protocol)&&/^\/(asset|media)\/[\w.-]+$/.test(u.pathname))return u.href
  }catch{}
  return ''
 }

 function create(){
  const players=new Map();
  function mount(host,{kind,label}){
   if(players.has(host))return players.get(host);
   const root=node('div','va-strip'),play=node('button','va-play'),plot=node('div','va-plot');
   const seek=node('input','va-seek'),time=node('span','va-duration'),status=node('span','va-status');
   const wave=node('div','va-wave'),limit=node('span','va-limit');
   root.dataset.kind=kind;root.hidden=true;
   root.setAttribute('role','group');root.setAttribute('aria-label',label);
   play.type='button';
   play.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path class="va-start" d="M6 4l14 8-14 8Z"/><path class="va-pause" d="M5 5h5v14H5zM14 5h5v14h-5z"/></svg>';
   seek.type='range';seek.min='0';seek.step='.01';seek.setAttribute('aria-label','Seek '+label);
   status.setAttribute('role','status');wave.setAttribute('aria-hidden','true');
   wave.innerHTML='<svg><path/><path/></svg>';
   const svg=wave.firstChild;
   wave.append(limit);plot.append(wave,seek);root.append(play,plot,time,status);host.append(root);
   let audio=null,src='',loading=null,playing=false,frame=0,resume=0,bins=null;
   const ready=()=>audio&&Number.isFinite(audio.duration)&&audio.duration>0;
   const position=()=>ready()?audio.currentTime:resume;
   const observer=new ResizeObserver(draw);
   function draw(){
    wave.classList.remove('va-samples');
    const width=wave.clientWidth,height=wave.clientHeight;
    if(!bins?.length||width<2||height<3)return;
    const count=Math.min(Math.ceil(width/4.4),bins.length);
    let path='';
    for(let j=0;j<count;j++){
     const end=Math.ceil((j+1)*bins.length/count);
     let peak=0;
     for(let n=Math.floor(j*bins.length/count);n<end;n++)peak=Math.max(peak,bins[n]);
     if(!peak)continue;
     const y=Math.max(.5,(height-3)*peak/2);
     path+='M'+((j+.5)*width/count).toFixed(1)+' '+(height/2-y).toFixed(1)+'v'+(2*y).toFixed(1)
    }
    if(!path)return;
    svg.setAttribute('viewBox','0 0 '+width+' '+height);
    for(const p of svg.children)p.setAttribute('d',path);
    wave.classList.add('va-samples')
   }
   function update(){
    if(!ready())return;
    const t=audio.currentTime,d=audio.duration;
    const str=clock(t)+' / '+clock(d);
    if(time.title!==str){
     time.title=str;time.textContent=kind==='output'?str:clock(d);
     seek.setAttribute('aria-valuetext',clock(t)+' of '+clock(d))
    }
    seek.value=t;
    wave.style.setProperty('--va-played',Math.min(100,100*t/d)+'%')
   }
   function tick(){
    update();
    if(playing&&audio&&!audio.paused)frame=requestAnimationFrame(tick)
   }
   function transport(on){
    playing=on;
    play.setAttribute('aria-pressed',String(on));
    play.title=(on?'Pause ':'Play ')+label;
    play.setAttribute('aria-label',play.title);
    cancelAnimationFrame(frame);tick()
   }
   function stop(){
    if(audio){audio.pause();transport(false)}
   }
   function otherStarted(event){
    if(playing&&event.target!==audio&&event.target instanceof HTMLMediaElement&&!event.target.paused)stop()
   }
   async function start(){
    const target=audio;
    if(!target)return;
    for(const player of players.values())if(player!==api)player.stop();
    for(const n of document.querySelectorAll('#create audio,#create video,dialog[open] audio,dialog[open] video')){
     if(n!==target&&!n.paused)n.pause()
    }
    transport(true);
    try{await target.play()}
    catch(e){
     if(target!==audio||!playing)return;
     stop();
     if(e.name!=='AbortError')window.notice?.('Unable to play this preview. Check the audio file and try again.')
    }
   }
   play.onclick=()=>playing?stop():start();
   seek.oninput=()=>{if(ready()){audio.currentTime=+seek.value;update()}};
   function release(){
    loading?.abort();loading=null;
    observer.disconnect();
    stop();
    if(audio){
     audio.removeAttribute('src');audio.load();audio.remove();audio=null
    }
    bins=null;
    for(const path of svg.children)path.removeAttribute('d');
    root.hidden=true
   }
   function sync(item,keepPosition=false){
    const url=localURL(item);
    if(src===url)return;
    const at=keepPosition?position():0,continuing=keepPosition&&playing;
    release();src=url;resume=at;
    if(!src)return;
    const controller=new AbortController(),{signal}=controller;
    loading=controller;
    audio=node('audio','va-audio');audio.hidden=true;audio.preload='metadata';root.append(audio);
    root.hidden=false;status.hidden=true;play.hidden=plot.hidden=time.hidden=false;
    play.disabled=seek.disabled=true;time.title='';time.textContent='–:––';
    wave.classList.remove('va-samples');wave.style.setProperty('--va-played','0%');limit.hidden=true;
    const listen=(event,fn)=>audio.addEventListener(event,fn,{signal});
    function failed(){
     stop();play.hidden=plot.hidden=time.hidden=true;
     status.textContent='Preview unavailable. Check the file or try WAV.';status.hidden=false
    }
    function duration(){
     if(!ready())return;
     seek.max=audio.duration;seek.disabled=false;
     limit.hidden=kind!=='sample'||audio.duration<=10;
     if(!limit.hidden)limit.style.left=1000/audio.duration+'%';
     update()
    }
    listen('loadedmetadata',()=>{
     play.disabled=false;
     if(resume>0&&ready())audio.currentTime=Math.min(resume,Math.max(0,audio.duration-.01));
     resume=0;duration();
     if(playing)start();
     // Bound the decoded PCM and queue one local waveform at a time. Long
     // recordings and formats that Web Audio cannot decode keep a plain seek bar.
     if(!ready()||audio.duration>360)return;
     const file=item.file;
     decoding=decoding.then(()=>!signal.aborted&&window.SongPlayer.waveform(url,signal,file)).then(data=>{
      if(!signal.aborted&&data){bins=data;draw()}
     }).catch(()=>{})
    });
    listen('error',failed);listen('durationchange',duration);
    listen('playing',()=>{if(playing)transport(true);else audio.pause()});
    listen('ended',stop);listen('pause',()=>{if(playing&&audio.paused)stop()});
    listen('timeupdate',update);listen('seeked',update);
    document.addEventListener('play',otherStarted,{capture:true,signal});
    observer.observe(wave);audio.src=url;transport(continuing)
   }
   const api={sync,stop};
   players.set(host,api);return api
  }
  return {mount,leave(){for(const player of players.values())player.sync(null)}}
 }
 return {create}
})();
