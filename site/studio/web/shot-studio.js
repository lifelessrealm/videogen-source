'use strict';
window.ShotStudio=(()=>{
 const moves=[
  ['locked','Locked','M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M11 12h2'],
  ['push','Push in','M16 16l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M7 10h6m-3-3v6'],
  ['pull','Pull back','M16 16l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M7 10h6'],
  ['panleft','Pan left','M21 12H3m6-6-6 6 6 6'],
  ['panright','Pan right','M3 12h18m-6-6 6 6-6 6'],
  ['rise','Rise','M12 21V3m-6 6 6-6 6 6']
 ];
 let browsing=false;
 const isStarter=()=>browsing||$('picked').hidden;
 const takes=()=>recentJobs().filter(j=>['wan','h3'].includes(j.settings.model));
 function chooseCamera(key){
  const camera=$('tune-camera');
  camera.value=key;
  camera.dispatchEvent(new Event('input',{bubbles:true}));
 }
 function sync(){
  if(tool!=='video')return;
  const camera=$('tune-camera').value;
  if($('shotCamera').value!==camera)$('shotCamera').value=camera;
  for(const b of $('shotMoves').children)b.setAttribute('aria-pressed',String(camera===b.dataset.motion));
  $('shotSpec').textContent=({wide:'16:9',tall:'9:16',square:'1:1'})[ratio]+'  ·  '+$('duration').value+' sec';
  $('modelType').classList.toggle('installed',online&&!!state.available[model()]);
  ShotPreview.sync()
 }
 function fineTune(input){
  const dialog=$('tuneDialog');
  if(!dialog.open)dialog.showModal();
  if(input)input.focus()
 }
 function mount(){
  for(const option of $('tune-camera').options)$('shotCamera').add(option.cloneNode(true));
  $('shotCamera').oninput=e=>chooseCamera(e.target.value);
  for(const [key,label,path] of moves){
   const b=button(label,()=>chooseCamera($('tune-camera').value===key?'auto':key),'shotMove');
   b.title=label+' · Select again to follow the prompt';
   b.dataset.motion=key;
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
   const line=document.createElementNS(svg.namespaceURI,'path');line.setAttribute('d',path);
   svg.append(line);b.prepend(svg);$('shotMoves').append(b)
  }
  $('fineTune').onclick=()=>fineTune();
  $('tuneDone').onclick=()=>$('tuneDialog').close();
  $('useScene').onclick=useStarter;
  $('motionDraft').onclick=()=>{browsing=false;choose(null)};
  sync()
 }
 function header(j){
  const video=tool==='video',draft=video&&!j;
  $('previewTitle').textContent=draft?'Motion preview':video?'Take':'Preview';
  $('shotSpec').hidden=!draft;
  $('useScene').hidden=!draft||!isStarter();
  $('motionDraft').hidden=!video||(!j&&!browsing);
  $('motionDraft').lastChild.textContent=j?'Motion preview':'My frame';
  $('viewer').classList.toggle('shotGuide',draft)
 }
 function preview(screen,cap){
  const [key,name]=starters[starter];
  ShotPreview.mount(screen,cap,isStarter()?{src:'/'+key+'.jpg',name}:{src:$('still').src,name:$('stillName').textContent});
 }
 function frameChanged(){
  browsing=false;
  if(tool==='video'){active=null;prev='';recent='';paint()}
 }
 function browse(index){
  browsing=!$('picked').hidden;
  choose(null,index)
 }
 return {mount,sync,header,preview,fineTune,frameChanged,isStarter,takes,browse};
})();
