'use strict';
// A framing guide made from the draft still. Never requests a generation or edits the source.
window.ShotPreview = (() => {
 const lenses={auto:1,wide:1,normal:1.08,portrait:1.32,macro:1.58};
 const moves={auto:'Auto',locked:'Locked',push:'Push in',pull:'Pull back',orbit:'Orbit',track:'Tracking',
  aerial:'Aerial',handheld:'Handheld',panleft:'Pan left',panright:'Pan right',rise:'Rise'};
 const glyph=path=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="'+path+'"/></svg>';
 const playIcon=glyph('M7 4.8q0-1.8 1.6-.8L20 11q1.6 1 0 2L8.6 20q-1.6 1-1.6-.8Z');
 const pauseIcon=glyph('M5 4h5v16H5zM14 4h5v16h-5z');
 const clock=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
 let player,gridOn=false;

 // Translate the image opposite the camera's travel, allowing extra crop at the edges.
 function pose(camera,t,seconds){
  const p=t*t*(3-2*t),x=2*p-1;
  switch(camera){
   case 'locked':return [1];
   case 'push':return [1+.26*p];
   case 'pull':return [1+.26*(1-p)];
   case 'panleft':return [1.24,11*x];
   case 'panright':return [1.24,-11*x];
   case 'rise':return [1.22,0,10*x];
   case 'orbit':return [1.22+.08*Math.cos(x*Math.PI/2),-9*Math.sin(x*Math.PI/2),3*Math.cos(x*Math.PI)];
   case 'track':return [1.19,-8*(2*t-1),1.3*Math.sin(t*Math.PI*2)];
   case 'aerial':return [1.36-.22*p,4*x,-5*x];
   case 'handheld':return [1.06,1.2*Math.sin(seconds*2.3)+.3*Math.sin(seconds*8),
     .9*Math.sin(seconds*3.7)+.3*Math.cos(seconds*10),.45*Math.sin(seconds*2)];
   default:return [1+.09*p];
  }
 }

 function draw(s){
  const fraction=s.time/s.duration;
  const [zoom,x=0,y=0,roll=0]=pose(s.camera,fraction,s.time);
  s.photo.style.transform='translate('+x+'%,'+y+'%) rotate('+roll+'deg) scale('+(zoom*lenses[s.lens])+')';
  s.seek.value=s.time;
  s.seek.style.setProperty('--played',fraction*100+'%');
  const elapsed=clock(s.time)+'.'+Math.floor(10*s.time)%10;
  const label=elapsed+' / '+clock(s.duration);
  if(s.timecode.textContent!==label){
   s.timecode.textContent=label;
   s.seek.setAttribute('aria-valuetext',label);
  }
 }
 function sync(){
  const s=player;
  if(!s||!s.stage.isConnected)return;
  const duration=Number($('duration').value)||5;
  const camera=$('tune-camera')?.value||'auto',lens=$('tune-lens')?.value||'auto';
  const [w,h]=$('exportSize')?.value==='original'?dimensions($('quality').value):
    ratio==='wide'?[16,9]:ratio==='tall'?[9,16]:[1,1];
  if(s.duration===duration&&s.camera===camera&&s.lens===lens&&s.aspect===w/h)return;
  s.time=s.time/s.duration*duration;
  s.seek.max=s.duration=duration;
  s.camera=camera;
  s.lens=lens;
  s.aspect=w/h;
  s.frame.style.setProperty('--shot-aspect',s.aspect);
  s.motion.textContent=moves[s.camera];
  draw(s);
 }
 function setPlayback(s,playing){
  s.play.innerHTML=playing?pauseIcon:playIcon;
  s.play.setAttribute('aria-label',s.play.title=(playing?'Pause':'Play')+' motion guide');
 }
 function leave(){
  const s=player;
  if(!s)return;
  if(s.raf){
   cancelAnimationFrame(s.raf);
   s.raf=0;
   setPlayback(s,false);
  }
  if(!s.stage.isConnected)player=null;
 }
 function tick(now){
  const s=player;
  if(!s?.raf)return;
  if(document.hidden||!s.stage.getClientRects().length)return leave();
  s.time=Math.min(s.duration,s.time+Math.max(0,now-s.last)/1000);
  s.last=now;
  draw(s);
  if(s.time>=s.duration)leave();
  else s.raf=requestAnimationFrame(tick);
 }
 function toggle(s){
  if(s.raf)return leave();
  if(s.time>=s.duration)s.time=0;
  s.last=performance.now();
  setPlayback(s,true);
  s.raf=requestAnimationFrame(tick);
 }
 function placeControls(){
  const s=player;
  if(!s?.stage.isConnected)return;
  const host=document.fullscreenElement?.contains(s.stage)&&!document.fullscreenElement.contains(s.cap)?s.stage:s.cap;
  if(host!==s.bar.parentElement)host.append(s.bar);
 }
 document.addEventListener('fullscreenchange',placeControls);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)leave()});
 window.addEventListener('pagehide',leave);

 function mount(screen,cap,{src,name}){
  if(player?.stage.parentElement===screen&&player.src===src&&player.photo.alt===name){
   placeControls();sync();return;
  }
  leave();
  const stage=el('div','shot-stage'),frame=el('div','shot-frame');
  const backdrop=el('img','shot-backdrop'),photo=el('img','hero');
  backdrop.alt='';
  photo.alt=name;
  photo.draggable=backdrop.draggable=false;
  const badge=el('div','shot-badge'),motion=el('span'),grid=el('button');
  motion.id='shot-motion';
  badge.title='Illustrative camera movement and lens crop on a still image. The generated shot may differ.';
  badge.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"><circle cx="12" cy="12" r="9"/><path d="M14 3.2 8.5 13m12-4h-11m10 8-5.6-9.6M10 20.8 15.5 11M3.5 15h11m-10-8 5.6 9.6"/></svg>';
  badge.append(motion,el('span','shot-source',$('useScene').hidden?'· Guide':'· Sample'));
  grid.id='shot-grid';grid.type='button';
  grid.setAttribute('aria-label',grid.title='Rule of thirds grid');
  grid.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m6-18v18M3 9h18M3 15h18"/></svg>';
  function updateGrid(){
   grid.setAttribute('aria-pressed',String(gridOn));
   frame.classList.toggle('show-thirds',gridOn);
  }
  grid.onclick=()=>{gridOn=!gridOn;updateGrid()};
  updateGrid();
  frame.append(photo);
  stage.append(backdrop,frame,badge,grid);

  const bar=el('div','shot-transport'),play=el('button'),seek=el('input'),timecode=el('span');
  play.id='shot-play';play.type='button';timecode.id='shot-time';
  Object.assign(seek,{id:'shot-seek',type:'range',min:0,step:.01,value:0});
  seek.setAttribute('aria-label','Scrub motion guide');
  const s=player={stage,frame,photo,motion,cap,bar,play,seek,timecode,src,raf:0,time:0,duration:1};
  setPlayback(s,false);
  play.onclick=()=>toggle(s);
  seek.oninput=()=>{s.time=Number(seek.value);s.last=performance.now();draw(s)};
  photo.onerror=()=>{
   if(player!==s)return;
   leave();
   play.disabled=seek.disabled=grid.disabled=true;
   photo.hidden=backdrop.hidden=true;
   frame.append(el('span','shot-unavailable','Preview unavailable'));
  };
  bar.append(play,seek,timecode);
  screen.replaceChildren(stage);
  cap.replaceChildren(el('span','shot-scene-name',name),bar);
  photo.src=backdrop.src=src;
  placeControls();sync();
 }
 return {mount,sync,leave};
})();
