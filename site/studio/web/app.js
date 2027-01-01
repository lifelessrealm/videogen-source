'use strict';
const $=id=>document.getElementById(id);
const token=document.querySelector('meta[name="studio"]').content;
const paths={
 ...workspaceIcons,
 clearLibrary:'M3 5h17M3 10h11M3 15h8M3 20h8 M15 14l6 6m0-6-6 6',
 hideRecent:'M3 3l18 18M9 5q8-2 13 7-1 2-3 4M15 19Q7 21 2 12q1-3 4-5M9 9q-2 6 5 6',
 removeLibrary:'M7 12h10 M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
 film:'M5 5h8q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3z M16 10l5-3q1-.6 1 .6v8.8q0 1.2-1 .6l-5-3',
 create:'M14 5l5 5 M3 21l1-5L17 3q1.2-1.2 2.5 0L21 4.5q1.2 1.3 0 2.5L8 20z M13 21h8',
 grid:'M5 3h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V5q0-2 2-2z M16 3h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2V5q0-2 2-2z M5 14h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2z M16 14h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2v-3q0-2 2-2z',
 sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0 M12 1.5V4 M12 20v2.5 M1.5 12H4 M20 12h2.5 M4.6 4.6l1.7 1.7 M17.7 17.7l1.7 1.7 M4.6 19.4l1.7-1.7 M17.7 6.3l1.7-1.7',
 moon:'M20.9 14.6A9.2 9.2 0 0 1 9.4 3.1a9.1 9.1 0 1 0 11.5 11.5Z',
 left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',
 expand:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
 shrink:'M9 3v6H3 M15 3v6h6 M15 21v-6h6 M9 21v-6H3',
 copy:'M8 10q0-2 2-2h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2z M4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
 check:'M5 12l4.5 4.5L19 7',
 folder:'M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M4 10h16',
 power:'M12 2v10 M6.5 5.5a9 9 0 1 0 11 0',
 x:'M6 6l12 12 M6 18 18 6',down:'M6 9l6 6 6-6',
 reset:'M3 5v6h6 M3 11a9 9 0 1 1 2.2 7.2',
 dice:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2 M7 7h.5 M16 7h.5 M12 12h.5 M7 17h.5 M16 17h.5',
 upload:'M4 7a3 3 0 0 1 3-3h6 M20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7 M16 6h6 M19 3v6 M4 17l5-5 3 3 3-3 5 5 M8 8h1',
 clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
 sliders:'M3 7h4m4 0h10 M3 17h10m4 0h4 M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
 stars:'M10 4C11 10 12 11 18 12C12 13 11 14 10 20C9 14 8 13 2 12C8 11 9 10 10 4Z M18 2v5 M15.5 4.5h5 M20 16v4 M18 18h4',
 save:'M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5',volume:'M4 9h4l5-4v14l-5-4H4z M17 8q4 4 0 8 M20 5q6 7 0 14',
 arrow:'M4 12h16 M14 6l6 6-6 6'
};
function icon(k){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+paths[k]+'"/></svg>'}
document.querySelectorAll('[data-icon]').forEach(n=>n.innerHTML=icon(n.dataset.icon));
const starters=[
 ['abyss','Into the blue','A luminous jellyfish pulses through a shaft of blue light. Follow its translucent bell as the current draws long amber threads through the water.'],
 ['halo','Desert halo','A giant chrome ring turns above wind-sculpted dunes. Track sideways as the sun catches the rim and long shadows sweep over the sand.'],
 ['pulse','Liquid gold','Orbit a fluted glass perfume bottle on a black reflecting pool. Amber light bends through the crystal as ripples spread across the surface.'],
 ['bloom','In full bloom','Glossy violet petals spiral open to reveal a golden center. A slow orbit catches the reflections moving over each petal against a plum backdrop.']
];
const ideas=starters.map(s=>s[2]).concat(['An empty copper train crosses a snowy mountain bridge at dawn. Wide aerial view, drifting steam and peach clouds, gentle tracking shot.','A miniature glass sailboat crosses a rippling ink-blue sea under a paper moon. Slow tabletop pan, tiny reflections, dreamy stop-motion.','A surfer cuts through a bright turquoise wave. Underwater view moving alongside the board, bubbles streaming past, shafts of sunlight.']);
const sizes={draft:[[640,352],[352,640],[480,480]],standard:[[864,480],[480,864],[640,640]],high:[[1280,704],[704,1280],[928,928]],h3:[[1344,768],[768,1344],[1024,1024]]};
const labels={editor:'Timeline editor',image:'Image studio',narrate:'Voice & captions',wan:'Wan 2.2',h3:'MiniMax H3',edit:'Video export',music:'ACE-Step 1.5 Turbo',music_base:'ACE-Step 1.5 Base',music_xl:'ACE-Step XL Turbo',music_xl_base:'ACE-Step XL Base',music_xl_sft:'ACE-Step XL SFT',montage:'Music video',voice:'Seed-VC',faces:'Face swap',reference:'H3 Ref2VA',mesh:'Built-in 3D',triposr:'TripoSR',triposg:'TripoSG',hunyuan:'Hunyuan3D 2 MV',hunyuan2:'Hunyuan3D 2',hunyuan21:'Hunyuan3D 2.1'};
let state={jobs:[],available:{},ready:false},ratio='wide',frame='',reuse=null,active=null,starter=0,showScenes=true,sending=false,online=false,stopped=false,toastTimer,prev='',recent='',db='',view='create';
const model=()=>$('model').value;
const getJob=()=>state.jobs.find(j=>j.id===active&&!j.hiddenLibrary);
const live=j=>['rendering','queued','stopping'].includes(j.status);
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n}
function button(label,action,cls='outline'){let b=el('button',cls,label);b.onclick=action;return b}
function notice(msg,duration=4300){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,duration)}
async function api(path,data){
 const res=await fetch('/api/'+path,{method:data?'POST':'GET',headers:{'X-Studio':token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined,cache:'no-store'});
 if(res.status===403)throw Error('This window is out of date. Reopen Video Gen.');
 const body=await res.json();if(!res.ok)throw Error(body.error||'Request failed');return body
}
// A new loopback port is assigned at launch. Keep this preference with the theme.
let navHidden=false;
try{navHidden=document.cookie.split(/;\s*/).includes('video_gen_nav=hidden')}catch{}
function syncNavigation(){
 const toggle=$('navToggle'),shown=!navHidden&&view==='create';
 $('tools').hidden=!shown;
 document.documentElement.classList.toggle('nav-hidden',navHidden);
 const label=shown?'Hide navigation':'Show navigation';
 toggle.setAttribute('aria-expanded',String(shown));
 toggle.setAttribute('aria-label',label);
 toggle.title=label+(/Mac/.test(navigator.platform)?' (⌘B)':' (Ctrl+B)');
}
function toggleNavigation(){
 navHidden=view==='create'&&!navHidden;
 if(navHidden&&$('tools').contains(document.activeElement))$('navToggle').focus();
 if(view!=='create')openView('create');else syncNavigation();
 try{document.cookie='video_gen_nav='+(navHidden?'hidden':'shown')+'; Path=/; Max-Age=31536000; SameSite=Strict'}catch{}
 // Refit the tracks to the new preview width without reloading the editor or changing its zoom.
 if(tool==='editor')requestAnimationFrame(()=>$('timeline-zoom')?.dispatchEvent(new Event('input')));
}
$('navToggle').onclick=toggleNavigation;
document.addEventListener('keydown',e=>{
 if(e.defaultPrevented||e.isComposing||e.altKey||e.shiftKey||!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='b')return;
 if(e.target.isContentEditable||e.target.closest?.('input,textarea,select,[role="textbox"]')||
    document.querySelector('dialog[open]')||document.fullscreenElement===$('viewer'))return;
 e.preventDefault();
 if(!e.repeat)toggleNavigation();
},true);
syncNavigation();
function openView(which){
 if(which==='library'){ShotPreview.leave();if(directorWorkspaceOpen())window.StudioDirector.pause()}
 if(which==='library'){if(tool==='music')SongPlayer.leave();if(tool==='faces')SwapStudio.leave();if(tool==='voice')VocalStudio.leave();StudioCreative.leave();StudioEditor.leave?.()}
 if(which==='create'&&$('create').dataset.lastTool!==tool){
  $('create').dataset.lastTool=tool;
  $('extra').scrollTop=$('videoFields').scrollTop=$('viewer').parentElement.scrollTop=0
 }
 $('createView').setAttribute('aria-pressed',which==='create');$('libView').setAttribute('aria-pressed',which==='library');
 view=which;syncNavigation();if(which==='library')$('screen').querySelectorAll('video,audio').forEach(e=>e.pause());$('create').hidden=which!=='create';$('library').hidden=which==='create';$('createView').classList.toggle('on',which==='create');$('libView').classList.toggle('on',which==='library');
 if(which==='library')library();else if(tool==='music')SongPlayer.sync();else if(tool==='faces')SwapStudio.sync(getJob());else if(tool==='voice')VocalStudio.sync(getJob());window.scrollTo(0,0)
}
function dimensions(q){return sizes[q==='high'&&model()==='h3'?'h3':q][['wide','tall','square'].indexOf(ratio)]}
function controls(){
 const h=model()==='h3',q=$('quality').value,d=Number($('duration').value),count=state.jobs.filter(live).length;
 $('count').textContent=$('prompt').value.length+' / 2400';
 $('audioRow').hidden=!h;$('negRow').hidden=h;
 $('format').value=ratio;
 for(const o of $('quality').options){const v=Math.min(...dimensions(o.value));o.textContent=v+'p'+(o.value==='draft'?' · Draft':o.value==='high'?' · High':'')}
 const n=h?5+17*Math.ceil((d*24-5)/17):d*24+1;
 const extended=linkedVideo(),exp=$('exportSize').value;
 $('shotBox').hidden=!extended;VideoTuning.sync();
 const size=exp==='original'?dimensions(q).join(' × '):ratio==='square'?(exp==='hd'?'1080 × 1080':'2160 × 2160'):exp==='hd'?'1080p':'4K UHD';
 $('info').textContent=size+'   ·   '+(extended?d:(n/24).toFixed(1))+' s   ·   24 fps   ·   MP4'+(h&&$('audio').checked?' + audio':'');
 const warning=extended?Math.ceil(d/5)+' linked shots. Set starts and seeds in Fine-tune. Subjects and sound may drift.':q==='high'||d>5?'Long or high-resolution shots need more memory. Try a short 480p render first.':exp!=='original'?'The final export upscales the generated frames and crops edges to fit.':'';
 $('warning').hidden=!warning;$('warning').textContent=warning;
 const key=tool==='video'?model():toolControls();
 const needsModel=online&&state.ready&&!state.available[key]&&!['editor','narrate','image','montage','edit'].includes(key);
 $('go').dataset.setup=String(!!needsModel);
 $('go').disabled=!!(sending||!online||!state.ready||(!state.available[key]&&!needsModel)||(tool!=='video'&&!customReady&&!needsModel));
 const action=tool==='music'?StudioMusic.label():['image','narrate'].includes(tool)?StudioCreative.label?.(tool):'';
 $('goText').textContent=sending?importLabel||'Adding to queue…':!online?'Connecting…':state.error?'Engine offline':!state.ready?'Starting engine…':needsModel?state.installing?'View installation':'Choose models':!state.available[key]?'Awaiting setup':count?'Add to queue ('+count+' active)':action||notes[tool][3];
}
function linkedVideo(){
 const d=Number($('duration').value);
 return d>(model()==='h3'?10:8)||(d===10&&!!$('shots').value.trim())
}
function changeModel(){
 const h=model()==='h3';$('duration').replaceChildren();
 for(let sec=h?4:1;sec<=(h?10:8);sec++)$('duration').add(new Option(sec+' sec',sec));
 for(let d=h?15:10;d<=300;d+=5)$('duration').add(new Option((d%60===0?d/60+' min':d+' sec')+' · Linked',d));
 $('duration').value=h?5:3;$('steps').value=20;VideoTuning.load();
 $('modelMark').innerHTML=h?'<svg viewBox="0 0 28 24"><path d="M2 17V9m5 12V4m5 15V7m5 13V3m5 14V6m4 10v-6" stroke="#ff6856" stroke-width="2.7" stroke-linecap="round"/></svg>':'<svg viewBox="0 0 30 28"><path d="M2 10Q8 2 15 9T28 9M2 16q6-8 13-1t13 0M2 22q6-8 13-1t13 0" fill="none" stroke="#99a2ff" stroke-width="3.6" stroke-linecap="round"/></svg>';
 $('prompt').placeholder=h?'Describe the scene, action, camera movement, and any sounds or dialogue…':'Describe your scene, the movement, and how the camera follows it…';controls()
}
function setFrame(src='',name='',id=null){
 frame=id?'':src;reuse=id;$('pick').hidden=!!src;$('picked').hidden=!src;
 if(src)$('still').src=src;else $('still').removeAttribute('src');$('stillName').textContent=name;$('image').value='';draftChanged();
 ShotStudio.frameChanged();
}
function imageFile(file){
 if(!file)return;if(!['image/jpeg','image/webp','image/png'].includes(file.type)||file.size>20971520)return notice('Choose a PNG, JPEG or WebP under 20 MB.');
 const r=new FileReader();r.onload=()=>setFrame(r.result,file.name);r.onerror=()=>notice('Unable to open this image.');r.readAsDataURL(file)
}
async function useStarter(){
 if(document.fullscreenElement)await document.exitFullscreen();
 const [key,name,text]=starters[starter];
 try{const blob=await (await fetch('/'+key+'.jpg')).blob();imageFile(new File([blob],name+'.jpg',{type:'image/jpeg'}));$('prompt').value=text;ratio='wide';controls();$('prompt').focus();notice('Prompt and starting frame added.')}catch{notice('The starter image could not be opened.')}
}
function choose(id,index=starter){active=id;starter=index;prev='';recent='';paint();if(innerWidth<961)window.scrollTo(0,0)}
function stepScene(delta){
 if(tool!=='video'||active||$('paging').hidden)return;
 showScenes=true;
 choose(null,(starter+delta+starters.length)%starters.length);
}
function reuseJob(){
 const j=getJob();if(!j)return;const s=j.settings;if(!['wan','h3'].includes(s.model))return loadPanel(s);
 if(tool!=='video')switchTool('video',false);
 $('exportSize').value=s.export||'original';$('shots').value=s.shots||'';$('model').value=s.model;changeModel();
 for(const k of ['quality','duration','prompt','seed','steps','negative'])$(k).value=s[k];
 VideoTuning.load(s);$('audio').checked=s.audio;ratio=s.ratio;if(j.image)setFrame('/frame/'+j.id,'Original starting frame',j.id);else setFrame();
 controls();$('prompt').focus();notice('Loaded the prompt, frame and seed. Clear the seed for a variation.')
}
async function submit(){
 if($('go').dataset.setup==='true')return StudioModels.open();
 if(sending||$('go').disabled)return;
 let payload;
 if(tool==='video'){
 if(!$('prompt').value.trim()){$('prompt').focus();notice('Describe your shot or use a scene starter.');return}
 for(const input of [$('steps'),$('seed')])if(!input.checkValidity()){
  ShotStudio.fineTune(input);input.reportValidity();return
 }
 if(!VideoTuning.valid())return;
 payload={...VideoTuning.read(),model:model(),export:$('exportSize').value,shots:$('shots').value,extend:linkedVideo(),prompt:$('prompt').value,negative:$('negative').value,duration:+$('duration').value,steps:+$('steps').value,quality:$('quality').value,ratio,seed:$('seed').value===''?null:+$('seed').value,audio:$('audio').checked,image:frame,reuse};
 }
 sending=true;controls();
 try{if(tool!=='video')payload=await toolPayload(tool);payload.project=window.projectId||'';const result=tool==='music'?await StudioMusic.render(payload):await api('render',payload);active=result.id;showScenes=false;await refresh();$(tool==='music'?'songDock':tool==='faces'?'swapViewport':tool==='voice'?'vocalPlayer':'screen').scrollIntoView({block:'nearest',behavior:'smooth'});return true}catch(err){notice(err.message)}finally{sending=false;importLabel='';controls()}
}


function card(j,index){
 const scene=!j, [key,name]=starters[index]||[];
 const b=button('',()=>{if(scene)return ShotStudio.browse(index);choose(j.id);showScenes=false;const t=['wan','h3'].includes(j.settings.model)?'video':j.settings.model;switchTool(t,false);paint()},'card');
 const selected=scene?!active&&ShotStudio.isStarter()&&index===starter:j.id===active;
 if(scene||['wan','h3'].includes(j.settings.model))b.title=scene?name:j.settings.prompt;
 b.classList.toggle('on',selected);b.setAttribute('aria-pressed',selected);
 const box=el('div','frame'),src=scene?'/'+key+'.jpg':j.thumb?'/poster/'+j.id:j.image?'/frame/'+j.id:'';
 if(src){let img=el('img');img.loading='lazy';img.src=src;img.alt='';box.append(img)}
 else if(j.status==='done'&&['mp3','wav','flac'].includes(fileExt(j)))soundArt(box,j.settings.seed||0);
 else box.append(glyph(live(j)?'clock':notes[j.settings.model]?.[2]||'film'));
 if(scene&&selected)box.append(glyph('check'));
 if(j)box.append(el('span','',j.status==='done'?j.media?.duration?j.media.duration.toFixed(1)+'s':j.settings.frames?(j.settings.frames/24).toFixed(1)+'s':fileExt(j).toUpperCase():j.status==='rendering'?j.progress+'%':j.status));
 b.append(box,el('strong','',scene?name:j.settings.prompt));
 if(j)b.append(el('small','',(labels[j.settings.method]||labels[j.settings.model])+' · '+new Date(j.created).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})));
 return b
}
function stage(j){
 ShotStudio.header(j);
 if(tool==='music'||tool==='faces'||tool==='voice'){
  if(disposeMesh){disposeMesh();disposeMesh=null}
  if($('screen').childElementCount){
   $('screen').querySelectorAll('audio,video').forEach(n=>n.pause());
   $('screen').replaceChildren();$('nextSteps').replaceChildren();prev=''
  }
  ShotPreview.leave();
  if(view==='create'){
   if(tool==='music')SongPlayer.sync();else if(tool==='voice')VocalStudio.sync(j);else SwapStudio.sync(j)
  }
  return
 }
 const screen=$('screen'),cap=$('caption');
 const scene=!j&&tool==='video';
 $('reuse').hidden=!j;$('download').hidden=j?.status!=='done';$('tag').hidden=!!j||scene;
 $('paging').hidden=!scene||!ShotStudio.isStarter();
 $('copy').hidden=scene?!ShotStudio.isStarter():!j?.settings.prompt;
 const marker=JSON.stringify([tool,j||starter]);if(marker===prev)return;prev=marker;
 if(j?.status!=='done'){$('download').removeAttribute('href');$('download').removeAttribute('download')}
 if(disposeMesh){disposeMesh();disposeMesh=null}
 screen.replaceChildren();ShotPreview.leave();cap.replaceChildren();$('nextSteps').replaceChildren();
 if(!j&&tool!=='video')return toolIntro();
 if(!j){
  $('pageNumber').replaceChildren(el('b','',String(starter+1).padStart(2,'0')),' / '+String(starters.length).padStart(2,'0'));
  ShotStudio.preview(screen,cap);return
 }
 const s=j.settings;
 if(j.status==='done'){
  mediaStage(j);
 }else{
  if(j.image){let pic=el('img','hero');pic.src='/frame/'+j.id;pic.alt='';screen.append(pic)}
  const box=el('div','busy');
  box.append(el('h3','',j.status==='rendering'?'Rendering · '+j.progress+'%':j.status==='queued'?'In queue':j.status==='failed'?'Render failed':j.status==='missing'?'Moved file':'Render stopped'));
  if(live(j)){const meter=el('progress');meter.max=100;meter.value=j.progress;box.append(meter)}
  box.append(el('p','',j.message));
  if(live(j)&&j.status!=='stopping')box.append(button('Cancel',async()=>{try{await api('cancel',{id:j.id});await refresh()}catch(e){notice(e.message)}}));
  else if(!live(j))box.append(button('Load settings',reuseJob));
  screen.append(box)
 }
 const m=j.media||{},dur=m.duration||s.frames/24||s.duration;
 const meta=[(labels[s.method]||labels[s.model]),(m.width||s.width)?(m.width||s.width)+' × '+(m.height||s.height):'',dur?dur.toFixed(1)+' s':'',s.seed!=null?'Seed '+s.seed:''].filter(Boolean);
 cap.append(el('strong','',meta.join('   ·   ')),el('p','',s.prompt));
}
function libraryJobs(){return state.jobs.filter(j=>!j.hiddenLibrary)}
function recentJobs(){return libraryJobs().filter(j=>!j.hiddenRecent)}
async function recentVisibility(j,hide){
 try{
  await api('queue',{action:hide?'hideRecent':'showRecent',id:j.id});
  recent='';db='';await refresh();
  notice(hide?'Removed from Recent. Still in Library.':'Restored to Recent.');
  const undo=button('Undo',()=>recentVisibility(j,!hide),'small');
  $('toast').append(undo)
 }catch(e){notice(e.message)}
}
function mediaCard(j){
 const wrap=el('div','mediaCard');
 const action=j.hiddenRecent?'Restore to Recent':'Remove from Recent';
 const b=button('',()=>recentVisibility(j,!j.hiddenRecent),'recentAction');
 b.title=action;b.setAttribute('aria-label',action);b.append(glyph(j.hiddenRecent?'restoreRecent':'x'));
 wrap.append(card(j),b);return wrap
}
function libraryCard(j){
 const wrap=mediaCard(j),title=wrap.querySelector('strong'),recent=wrap.querySelector('.recentAction');
 title.id='library-card-'+j.id;
 recent.title=j.hiddenRecent?'Restore to Recent':'Hide from Recent';
 recent.replaceChildren(glyph(j.hiddenRecent?'restoreRecent':'hideRecent'),el('span','',recent.title));
 recent.setAttribute('aria-label',recent.title);recent.setAttribute('aria-describedby',title.id);
 const remove=button('Remove',()=>reviewLibrary([j]),'libraryRemove');
 remove.prepend(glyph('removeLibrary'));remove.disabled=live(j);
 remove.title=remove.disabled?'Wait for this job to finish before removing it.':'Remove from Library';
 remove.setAttribute('aria-label','Remove from Library');remove.setAttribute('aria-describedby',title.id);
 const actions=el('div','libraryCardActions');
 actions.append(recent,remove);wrap.append(actions);
 return wrap
}
const libraryCount=n=>n+(n===1?' item':' items');
function libraryNotice(ids,message='Removed '+libraryCount(ids.length)+' from Library.'){
 notice(message,10000);
 const undo=button('Undo',async()=>{
  undo.disabled=true;
  try{
   const result=await api('queue',{action:'restoreLibrary',ids});
   await refresh();
   notice(result.changed.length?'Restored '+libraryCount(result.changed.length)+' to Library.':'No items needed restoring.');
  }catch(e){libraryNotice(ids,e.message)}
 },'small');
 $('toast').append(undo,button('Trash',()=>window.openTrash(),'small'));
}
function reviewLibrary(items,clear=false){
 // Freeze exactly what was reviewed. Polls can add or retry jobs while this dialog is open.
 const rows=items.filter(j=>!live(j)&&!j.hiddenLibrary);
 if(!rows.length)return;
 const dialog=el('dialog','libraryReview');
 const title=el('h2','',clear?'Clear library?':'Remove from Library?');
 title.id='library-review-title';dialog.setAttribute('aria-labelledby',title.id);
 const summary=el('p','','Move '+libraryCount(rows.length)+' from Library and Recent to Trash. Your files and projects stay on disk. You can restore these items from Trash.');
 summary.id='library-review-summary';dialog.setAttribute('aria-describedby',summary.id);
 dialog.append(title,summary);
 if(clear){
  const outside=rows.length-filterLibrary(rows).length;
  const busy=items.length-rows.length;
  if(outside)dialog.append(el('p','libraryWarning','This includes '+libraryCount(outside)+' outside your current search or filter.'));
  if(busy)dialog.append(el('p','',busy+(busy===1?' active job will stay':' active jobs will stay')+' in Library.'));
 }
 const list=el('ul','libraryReviewList');
 for(const j of rows){
  const item=el('li');
  item.append(el('strong','',j.settings.prompt||j.file),el('small','',j.file+' · '+j.status));
  list.append(item);
 }
 const error=el('p','libraryError');error.setAttribute('role','alert');
 const cancel=button('Cancel',()=>dialog.close(),'small');
 const confirm=button(clear?'Clear library':'Remove item',async()=>{
  confirm.disabled=cancel.disabled=true;error.textContent='';
  try{
   const eligible=new Set(libraryJobs().filter(j=>!live(j)).map(j=>j.id));
   const ids=rows.map(j=>j.id).filter(id=>eligible.has(id));
   if(!ids.length){dialog.close();return notice('These items are no longer available for removal.')}
   const result=await api('queue',{action:'removeLibrary',ids,confirmed:true});
   dialog.close();
   await refresh();
   const changed=new Set(result.changed);
   const removed=ids.filter(id=>changed.has(id));
   if(removed.length)libraryNotice(removed);
   else notice('No items were removed. Check the current Library.');
  }catch(e){error.textContent=e.message;confirm.disabled=cancel.disabled=false}
 },'primary');
 const actions=el('div','libraryActions');actions.append(cancel,confirm);
 dialog.append(list,error,actions);
 dialog.oncancel=e=>{if(confirm.disabled)e.preventDefault()};
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);dialog.showModal();cancel.focus()
}
function filterLibrary(jobs){
 const query=$('search').value.toLowerCase().trim(),f=$('filter').value;
 return jobs.filter(j=>(j.settings.prompt+' '+j.file).toLowerCase().includes(query)&&(f==='all'||(f==='hiddenRecent'&&j.hiddenRecent)||j.status===f||fileExt(j)===f||(f==='mp3'&&['wav','flac'].includes(fileExt(j)))||j.settings.model===f||(f==='live'&&live(j))))
}
function library(){
 const jobs=libraryJobs(),rows=filterLibrary(jobs);
 $('libraryCount').textContent=(rows.length===jobs.length?'':rows.length+' of ')+libraryCount(jobs.length);
 $('clearLibrary').disabled=!jobs.some(j=>!live(j));
 const key=JSON.stringify([rows,jobs.length,active]);if(db===key)return;db=key;$('grid').replaceChildren(...rows.map(libraryCard));
 if(!rows.length){
  const box=el('div','empty'),filtered=jobs.length>0;
  const action=filtered?button('Clear filters',()=>{$('search').value='';$('filter').value='all';library()}):button('Create a video',()=>switchTool('video'));
  box.append(glyph(filtered?'search':'grid'),el('h2','',filtered?'No matching items':'Your library is empty'),el('p','',filtered?'Try another prompt or filter.':state.jobs.some(j=>j.hiddenLibrary)?'Open Trash to restore removed items.':'Start with a written prompt or bring a still image to life.'),action);$('grid').append(box)
 }
}
function paint(){
 updateWorkspace();
 const count=libraryJobs().length;
 controls();$('navCount').hidden=!count;$('navCount').textContent=count;
 $('alert').hidden=online&&!state.error;$('alert').textContent=online?state.error:'Waiting for the local studio. If you closed it, reopen Video Gen.';
 $('system').classList.toggle('ready',state.ready&&online);$('gpu').textContent=!online?'Disconnected':state.error?'Engine offline':state.ready?state.gpu:'Starting ComfyUI…';
 if(view==='library')library();
 stage(getJob());
 if(tool==='music'||tool==='faces'||tool==='voice')return;
 const visible=tool==='video'?ShotStudio.takes():recentJobs();
 if(tool!=='video'){const id=JSON.stringify([tool,active,visible.filter(j=>active||j.settings.model===tool).slice(0,6)]);if(recent!==id){recent=id;toolShelf()}return}
 const scenes=showScenes||!visible.length, marker=JSON.stringify([tool,scenes,starter,active,visible.slice(0,4)]);
 if(recent===marker)return;recent=marker;
 $('shelfTitle').textContent=scenes?'Scene starters':'Recent takes';
 $('shelfSwitch').hidden=!visible.length;$('shelfSwitch').replaceChildren(scenes?'Recent takes':'Scene starters',glyph('arrow'));
 $('strip').replaceChildren(...(scenes?starters.map((s,i)=>card(null,i)):visible.slice(0,4).map(mediaCard)))
}
let first=true,sequence=0,last=0;
async function refresh(){
 if(stopped)return;const n=++sequence;
 try{
  const next=await api('state');if(n<last||stopped)return;last=n;
  state=next;online=true;window.StudioSystem?.reflect();if(active&&!getJob()){active=null;prev='';recent=''}
  if(first){
   first=false;
   if(!state.available.wan&&state.available.h3){$('model').value='h3';changeModel()}
   if(!active&&!directorWorkspaceOpen()&&recentJobs().length){
    const latest=recentJobs().find(live)||recentJobs()[0];
    active=latest.id;showScenes=false;
    if(notes[latest.settings.model])switchTool(latest.settings.model,false)
   }
  }
 }catch{if(n<last||stopped)return;online=false}
 paint()
}
function dialog(title,content,confirm=false){
 $('title').textContent=title;$('about').textContent=content;$('confirm').hidden=!confirm;$('dialog').showModal()
}
$('createView').onclick=()=>openView('create');$('libView').onclick=()=>openView('library');
$('go').title='Generate video (Ctrl + Enter)';
$('previous').onclick=()=>stepScene(-1);
$('next').onclick=()=>stepScene(1);
$('copy').onclick=async()=>{
 try{await navigator.clipboard.writeText(getJob()?.settings.prompt||starters[starter][2]);notice('Prompt copied.')}
 catch{notice('Select the prompt text and press Ctrl+C to copy it.')}
};
$('expand').hidden=!document.fullscreenEnabled;
$('expand').onclick=async()=>{
 try{
  if(document.fullscreenElement)await document.exitFullscreen();
  else await $('viewer').requestFullscreen();
 }catch{notice('Full screen is unavailable in this window.')}
};
document.addEventListener('fullscreenchange',()=>{
 const expanded=document.fullscreenElement===$('viewer');
 const b=$('expand');b.title=expanded?'Exit full screen':'Expand preview';
 b.setAttribute('aria-label',b.title);b.replaceChildren(glyph(expanded?'shrink':'expand'));
});
$('viewer').onkeydown=e=>{
 if($('paging').hidden||e.target.matches('input,select,textarea')||!['ArrowLeft','ArrowRight'].includes(e.key))return;
 e.preventDefault();stepScene(e.key==='ArrowLeft'?-1:1)
};
$('model').onchange=()=>{
 const {camera,lens}=VideoTuning.read(),duration=$('duration').value;
 changeModel();
 if([...$('duration').options].some(o=>o.value===duration))$('duration').value=duration;
 VideoTuning.load({camera,lens});controls()
};
for(const id of ['quality','duration','prompt','audio','exportSize'])$(id).oninput=controls;
$('format').oninput=()=>{ratio=$('format').value;controls()};
$('go').onclick=submit;$('prompt').onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter')submit()};
$('pick').onclick=()=>$('image').click();$('clearImage').onclick=()=>setFrame();
$('image').onchange=e=>imageFile(e.target.files[0]);
$('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('drag')};
$('drop').ondragleave=()=>$('drop').classList.remove('drag');
window.ondragover=e=>e.preventDefault();window.ondrop=e=>{e.preventDefault();$('drop').classList.remove('drag');if(view==='create'&&tool==='video')imageFile(e.dataTransfer.files[0])};
window.addEventListener('paste',e=>{if(e.clipboardData.files[0]&&view==='create'&&tool==='video'){e.preventDefault();imageFile(e.clipboardData.files[0])}});
$('inspire').onclick=()=>{let pool=ideas.filter(i=>i!==$('prompt').value);$('prompt').value=pool[Math.floor(Math.random()*pool.length)];controls();$('prompt').focus()};
$('reset').onclick=()=>{if(sending)return;if(tool!=='video')return resetPanel(tool);$('exportSize').value='original';$('shots').value='';ratio='wide';$('prompt').value='';$('seed').value='';$('quality').value='standard';$('negative').value=$('negative').defaultValue;$('audio').checked=true;setFrame();changeModel();showScenes=true;choose(null,0)};
$('reuse').onclick=reuseJob;
$('shelfSwitch').onclick=()=>{
 if(tool!=='video')return openView('library');
 showScenes=!showScenes;paint()
};
$('search').oninput=library;$('filter').onchange=library;
$('clearLibrary').onclick=()=>reviewLibrary(libraryJobs(),true);
$('folder').onclick=$('openFolder').onclick=()=>api('folder',{}).catch(e=>notice(e.message));
$('modelSettings').onclick=()=>StudioModels.open();
$('system').onclick=()=>{
 dialog('Studio status','');
 const box=$('about');
 if(!online){box.append(el('p','','Disconnected. Reopen Video Gen to check the local engine.'));return}
 box.append(el('h3','',state.gpu||'Local engine'),el('p','',state.error||state.setup||(state.ready?'Ready to render':'Starting ComfyUI…')));
 window.StudioSystem?.dashboard(box);
 const engines=el('div','engines');
 for(const [key,name] of Object.entries(labels)){
  const row=el('div','row',name),installed=state.available[key];
  row.append(el('span',installed?'installed':'',installed?'Installed':'Incomplete'));engines.append(row)
 }
 box.append(engines);
 if(state.folder)box.append(el('strong','',state.folder.replace(/Videos$/,'')),el('p','',state.free+' GB free'));
 box.append(el('p','tip','Try 3 seconds on Wan or 5 seconds on H3 at 480p. H3 can generate audio from your prompt.'),el('p','tip','Active renders continue when you close the window. Reopen Video Gen to check progress. If you closed while paused, use Retry in the queue.'))
};
$('dialog').onclose=()=>$('about').replaceChildren();
$('dismiss').onclick=()=>$('dialog').close();
$('quit').onclick=()=>state.jobs.some(live)?notice('Finish or cancel your queued jobs first.'):dialog('Quit Video Gen?','Your library stays on disk. This stops ComfyUI and releases GPU memory.',true);
$('confirm').onclick=async()=>{try{await saveBeforeClose();await api('quit',{});stopped=true;$('dialog').close();document.body.replaceChildren(el('div','empty','Video Gen is closed. You can close this window.'));window.close()}catch(e){$('dialog').close();notice(e.message)}};
initTools();SongPlayer.mount($('songDock'));initWorkspace();changeModel();ShotStudio.mount();stage(null);refresh();setInterval(refresh,1600);
