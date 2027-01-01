'use strict';
// The Director owns a draft. Only reviewed jobs are queued, one at a time.
// Persist IDs immediately, so reopening a project can pick up an interrupted cut.
window.StudioDirector=(()=>{
 const cameras={auto:'As written',locked:'Static',push:'Push in',pull:'Pull back',panleft:'Pan left',panright:'Pan right',rise:'Rise',orbit:'Orbit',track:'Tracking',aerial:'Aerial',handheld:'Handheld'};
 const styles={cinema:'Film',neon:'Neon',mono:'Mono',performance:'Stage performance',narrative:'Story film',dream:'Dreamscape',animation:'Painted animation',abstract:'Abstract motion'};
 const presets={story:'Short film',concert:'Live performance',travel:'Road movie',visualizer:'Abstract visualizer'};
 const looks={neon:'Electric magenta and cyan neon, glossy reflections, deep shadows',mono:'High contrast monochrome photography, silver highlights, deep blacks',cinema:'Cinematic realism, layered depth, film grain, amber rim lighting',performance:'Live concert, moving stage lights, handheld performance photography',narrative:'Narrative short film, motivated camera, natural light',dream:'Surreal dreamscape, luminous atmospheric color',animation:'Expressive hand-drawn animation, painted backgrounds',abstract:'Rhythmic kinetic sculpture, bold geometric forms'};
 const models={wan:'Wan',h3:'MiniMax H3'},qualities={draft:'Draft',standard:'Standard',high:'High'},ratios={wide:'16:9',tall:'9:16',square:'1:1'},sizes={'720':'720p',hd:'1080p',uhd:'4K'};
 const planners={offline:'Offline · Beat grid',qwen:'Qwen 2.5 · 0.5B',qwen15:'Qwen 2.5 · 1.5B',qwen17:'Qwen 3 · 1.7B',qwen4:'Qwen 3 · 4B',qwen7:'Qwen 2.5 · 7B',qwen8:'Qwen 3 · 8B'};
 const audioExt='.mp3,.wav,.flac,.m4a,.ogg,.aac',images='.png,.jpg,.jpeg,.webp',visualExt=images+',.mp4,.mov,.webm,.mkv,.m4v,.avi';
 const txt=(s,n)=>typeof s==='string'?s.slice(0,n):'',pick=(s,choices,def)=>Object.hasOwn(choices,s)?s:def;
 const copy=v=>JSON.parse(JSON.stringify(v)),exact=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s)?s:'';
 const num=(n,lo,hi,fallback)=>Number.isFinite(n)&&n>=lo&&n<=hi?n:fallback;
 const fix=n=>Math.round(n*1000)/1000;
 const fits=(item,exts)=>exts.split(',').some(s=>item?.name?.toLowerCase().endsWith(s));
 function asset(a,exts){
  if(typeof a?.id!=='string'||!/^(?:job\.[a-f0-9]{24}|[a-f0-9]{32}\.[a-z0-9]{2,4})$/.test(a.id))return null;
  const item={id:a.id,name:txt(a.name,200)};
  return fits(item,exts)?item:null
 }
 const jobAsset=(j,exts)=>j?.status==='done'&&exact(j.id)?asset({id:'job.'+j.id,name:j.file},exts):null;
 const selected=s=>s?.takes[s.pick]||null;
 const castEntry=c=>({name:txt(c?.name,100),description:txt(c?.description,800),asset:asset(c?.asset,images)});
 function cleanMusic(m={}){
  const result={model:'music',prompt:txt(m?.prompt,2400),lyrics:txt(m?.lyrics,6000),bpm:num(m?.bpm,30,240,120),duration:num(m?.duration,10,300,30),assets:{}};
  for(const key of ['language','timesignature','seed','keyscale','musicModel','format','vocalStyle','delivery','musicMode','stem','effect','loudness','backingMode','leadGain','bedGain','backingGain','masterGain','fadeIn','fadeOut','separator','drumGain','bassGain','otherGain','leadPan','bedPan','drumPan','bassPan','otherPan','backingPan','eqLow','eqMid','eqHigh','reverb','compression'])
   if(typeof m?.[key]==='string'||Number.isFinite(m?.[key]))result[key]=typeof m[key]==='string'?m[key].slice(0,80):m[key];
  if(result.timesignature!==undefined)result.timesignature=String(result.timesignature);
  for(const key of ['source','reference','backing'])result.assets[key]=[asset(m?.assets?.[key]?.[0],key==='reference'?audioExt+',.mp4,.mov,.webm,.mkv,.m4v,.avi':audioExt)].filter(Boolean);
  if(Array.isArray(m?.sections)&&m.sections.length)result.sections=m.sections.slice(0,24).map(v=>({
   type:txt(v?.type,30),direction:txt(v?.direction,64),lyrics:txt(v?.lyrics,6000),repeat:num(v?.repeat,1,4,1),vocalStyle:txt(v?.vocalStyle,20)||'auto',delivery:txt(v?.delivery,20)||'auto'}));
  return result
 }
 function clean(a){
  a=a||{};
  const scenes=Array.isArray(a.scenes)?a.scenes.slice(0,24).map(s=>{
   const takes=(Array.isArray(s?.takes)?s.takes:[]).slice(0,30).map(t=>asset(t,visualExt)).filter(Boolean);
   return {at:num(s?.at,0,301,0),seconds:num(s?.seconds,.1,301,1),energy:num(s?.energy,0,100,0),section:txt(s?.section,45),
    camera:pick(s?.camera,cameras,'auto'),cue:txt(s?.cue,500),prompt:txt(s?.prompt,1200),takes,pick:Math.floor(num(s?.pick,0,takes.length-1,0)),locked:!!takes.length&&s?.locked===true,pending:exact(s?.pending)}
  }):[];
  return {mode:a.mode==='existing'?'existing':'new',music:cleanMusic(a.music),song:asset(a.song,audioExt),output:asset(a.output,'.mp4'),
   pendingSong:exact(a.pendingSong),pendingExport:exact(a.pendingExport),style:pick(a.style,styles,'cinema'),model:pick(a.model,models,'wan'),
   ratio:pick(a.ratio,ratios,'wide'),quality:pick(a.quality,qualities,'draft'),export:pick(a.export,sizes,'720'),planner:pick(a.planner,planners,'offline'),
   cast:castEntry(a.cast),concept:txt(a.concept,900),preset:pick(a.preset,presets,'story'),scenes,count:Math.floor(num(a.count,1,24,6)),duration:num(a.duration,0,301,0),
   manual:num(a.manual,30,240,0),bpm:num(a.bpm,30,240,0),offset:num(a.offset,0,10,0),method:txt(a.method,200),warning:txt(a.warning,400),
   tempoSource:txt(a.tempoSource,30)}
 }
 const popup=el('dialog','mv-director'),inline=el('section','mv-director mv-embedded');
 let modal=popup,player=null,tab='direction',settings=false,arranging=false;
 const embedded=()=>modal===inline&&inline.open;
 const blocked=()=>!!running||!!pending();
 const inertByDirector=new Set();
 function guardShell(hold){
  if(hold&&embedded()){
   for(const n of document.querySelectorAll('#tools,.top nav,#assistantToggle,#studioAssistant,#kitLaunch,#modelSettings,#appUpdates')){
    if(!n.inert){n.inert=true;inertByDirector.add(n)}
   }
  }else{
   for(const n of inertByDirector)n.inert=false;
   inertByDirector.clear()
  }
 }
 function isolate(n){
  n.onpaste=e=>e.stopPropagation();n.onkeydown=e=>{if(n!==inline||!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='s')e.stopPropagation()};
  n.ondrop=e=>{e.stopPropagation();if(e.dataTransfer?.files?.length)e.preventDefault()}
 }
 for(const n of [inline,popup]){isolate(n);n.setAttribute('aria-labelledby','mv-title')}
 document.body.append(popup);$('create').append(inline);
 popup.id='mv-director';
 let d=clean(),which=0,playingFinal=false,profiles=[],running=null,confirming=null;
 const save=()=>copy(embedded()?{...d,active:true}:d),current=()=>window.projectId||'',dirty=()=>draftChanged();
 const get=k=>modal.querySelector('#mv-'+k);
 function load(data){
  if(confirming)confirming.close();
  running=null;guardShell(false);d=clean(data);which=0;playingFinal=false;
  tab=d.scenes.length?'scene':'direction';settings=false;arranging=false;
  if(modal.open)draw()
 }
 function referencedMedia(){
  const refs=new Set();
  for(const item of [d.song,d.output,d.cast.asset,...Object.values(d.music.assets).flat(),...d.scenes.flatMap(s=>s.takes)])
   if(item?.id.startsWith('job.'))refs.add(item.id.slice(4));
  return [...refs,...[d.pendingSong,d.pendingExport,...d.scenes.map(s=>s.pending)].filter(Boolean)]
 }
 const group=(cls,...nodes)=>{const n=el('div',cls);n.append(...nodes.filter(Boolean));return n};
 const row=(...items)=>group('mv-row',...items),hint=t=>el('small','mv-hint',t);
 const id=(n,k)=>{n.id='mv-'+k;return n};
 const requireOk=(ok,msg)=>{if(!ok)throw Error(msg)};
 function status(msg,error=false){
  const n=get('status');if(n){n.textContent=msg;n.classList.toggle('mv-error',error)}
 }
 const safe=async f=>{try{await f()}catch(e){status(e.message,true)}};
 function action(text,key,f,primary=false,disabled=false){
  const b=id(button(text,()=>safe(f),primary?'mv-action':'outline'),key);
  b.disabled=disabled;return b
 }
 function field(title,n){const label=el('label','mv-field');label.append(el('span','',title),n);return label}
 function input(key,text,value,change,max=900,lines=0){
  const n=id(el(lines?'textarea':'input'),key);
  n.value=value;n.placeholder=text;n.maxLength=max;
  if(lines)n.rows=lines;
  n.oninput=()=>{change(n.value);dirty()};return n
 }
 function number(key,value,min,max,change,step=1){
  const n=id(el('input'),key);Object.assign(n,{type:'number',min,max,step,value});
  n.onchange=()=>safe(()=>{if(!n.value||!n.checkValidity()){n.value=value;throw Error('Choose a number between '+min+' and '+max+'.')}
   change(+n.value);value=+n.value;dirty()});return n
 }
 function select(key,options,value,change){
  const n=id(el('select'),key);for(const [k,title] of Object.entries(options))n.add(new Option(title,k));
  n.value=value;n.onchange=()=>safe(async()=>{await change(n.value);dirty()});return n
 }
 const prefs=(key,label,choices)=>field(label,select(key,choices,d[key],v=>{d[key]=v}));
 function approve(title,description,summary,yes){
  pause();
  return new Promise(resolve=>{
   const c=confirming=el('dialog','mv-confirm');c.setAttribute('aria-label',title);
   isolate(c);
   c.append(el('h2','',title),description instanceof Node?description:el('p','',description));
   if(summary)c.append(el('pre','',summary));
   const back=button('Back',()=>c.close()),ok=button(yes,()=>c.close('yes'),'mv-action');
   ok.id='mv-approve';c.append(row(back,ok));document.body.append(c);
   c.onclose=()=>{if(confirming===c)confirming=null;c.remove();resolve(c.returnValue==='yes')};c.showModal();back.focus()
  })
 }
 function pause(){player?.pause()}
 function dispose(){player?.destroy();player=null}
 function close(){
  if(running){status('Pause this run before leaving.');return false}
  dispose();modal.replaceChildren();
  if(embedded()){
   inline.open=false;inline.removeAttribute('open');
   inline.removeAttribute('id');modal=popup;popup.id='mv-director'
  }else popup.close();
  return true
 }
 popup.oncancel=e=>{if(running)e.preventDefault()};
 popup.onclose=()=>{if(modal===popup&&!popup.open){dispose();popup.replaceChildren()}};
 function check(task){
  requireOk(task===running&&task.draft===d&&task.project===current(),'The active project changed. No more jobs will be queued.');
  requireOk(!task.stop,'Run paused. Resume to reconnect to queued jobs.')
 }
 async function work(label,fn){
  requireOk(!running,'Finish the current operation first.');
  const task=running={project:current(),draft:d,stop:false,job:'',own:false};
  pause();guardShell(true);draw();status(label);let msg='',error=false;
  try{msg=await fn(task)}
  catch(e){msg=e.message;error=true}
  finally{if(running===task){running=null;guardShell(false);draw();status(msg||'Ready',error)}}
 }
 async function chooseFile(exts,f){
  const file=el('input');file.type='file';file.accept=exts;
  const before=d;
  file.onchange=()=>safe(async()=>{
   const a=file.files[0];if(!a||before!==d||!modal.open||blocked())return;
   requireOk(fits(a,exts),'Choose a supported file.');
   await work('Importing '+a.name+'…',async task=>{
    const saved=asset(await saveImport({name:a.name,file:a}),exts);check(task);
    requireOk(saved,'Could not open this media type.');
    await f(saved);dirty();return 'Imported '+saved.name
   })
  });file.click()
 }
 function library(key,exts,f){
  const choices=state.jobs.filter(j=>!j.hiddenLibrary).map(j=>jobAsset(j,exts)).filter(Boolean);
  const sel=select(key,{'':'From Library',...Object.fromEntries(choices.map(a=>[a.id,a.name]))},'',async value=>{
   sel.value='';const entry=choices.find(a=>a.id===value);if(entry)await f(entry)
  });
  sel.setAttribute('aria-label','Choose '+key+' from Library');sel.disabled=!choices.length;return sel
 }
 function invalidate(){d.output=null;playingFinal=false}
 function resetPlan(){
  d.scenes=[];d.duration=d.offset=d.bpm=0;d.warning=d.method='';which=0;tab='direction';arranging=false;invalidate()
 }
 async function replaceSource(change){
  requireOk(!pending(),'Reconnect or detach the previous job first.');
  const before=d;
  if((d.song||d.scenes.length)&&!await approve('Change the soundtrack?','This clears the current storyboard and take selections. Files stay in Library or Imports.','','Change soundtrack'))return;
  if(before!==d||pending())return;
  resetPlan();d.song=null;d.manual=0;d.pendingSong=d.pendingExport='';change();dirty();draw()
 }
 function existing(item){
  const take=state.jobs.find(j=>'job.'+j.id===item.id&&!j.hiddenLibrary&&j.status==='done'&&j.settings?.model==='music');
  // The track already exists. Copy only its editable cues, never singer permissions or mix inputs.
  const lyrics=take?StudioMusic.words(take.settings):'';
  return replaceSource(()=>{d.mode='existing';d.song=item;d.music=cleanMusic({lyrics})})
 }
 function planPayload(a){
  return {action:'plan',song:a.song,bpm:a.mode==='existing'?a.manual:a.music.bpm,duration:a.music.duration,lyrics:StudioMusic.words(a.music).slice(0,6000),
   style:a.style,preset:a.preset,concept:a.concept.trim()||a.music.prompt.trim().slice(0,900),scenes:a.count,planner:a.planner}
 }
 async function makePlan(a,overrides=[]){
  const payload=planPayload(a);
  requireOk(a.mode==='new'||a.song,'Choose a song before planning.');
  requireOk(a.mode!=='new'||a.music.prompt.trim(),'Add the music prompt first.');
  requireOk(payload.concept,'Describe a story for this song first.');
  const result=await api('director',payload);
  requireOk(result.scenes?.length===a.count,'Could not complete this storyboard.');
  const planned=clean({...a,...result,output:null,concept:payload.concept});
  for(const {index,prompt,section,cue} of overrides){
   const s=planned.scenes[index-1];s.prompt=prompt;
   if(section!==undefined)s.section=section;
   if(cue!==undefined)s.cue=cue
  }
  return planned
 }
 async function plan(){
  if(d.scenes.length&&!await approve('Replace storyboard?','A new plan will replace all scenes and take selections, including locked scenes. Original files are kept.','','Replan'))return;
  await work('Planning scene boundaries and camera directions…',async task=>{
   const next=await makePlan(d);check(task);Object.assign(d,next);which=0;playingFinal=false;tab='scene';settings=false;arranging=false;dirty();
   return d.warning||'Storyboard ready. Review each prompt and cut before rendering.'
  })
 }
 const pending=()=>d.pendingSong||d.pendingExport||d.scenes.find(s=>s.pending)?.pending;
 async function checkpoint(task){
  check(task);dirty();
  if(task.project)await saveBeforeClose();
  check(task)
 }
 async function monitor(task,slot,key,payload,title){
  check(task);
  let id=slot[key];
  task.own=false;
  if(!id){
   status(title+' · Adding to queue…');
   const response=await api('render',{...payload,project:task.project});
   id=exact(response.id);requireOk(id,'No render ID received. Check the queue before retrying.');
   if(task.draft===d){slot[key]=id;dirty()}
   task.own=true;
   await checkpoint(task)
  }
  task.job=id;
  while(true){
   check(task);
   const snapshot=await api('state');check(task);
   const job=snapshot.jobs.find(j=>j.id===id);
   if(!job||job.settings?.model!==payload.model||(job.project||'')!==task.project){
    throw Error('Could not match the original '+title.toLowerCase()+' job. Check Queue, or detach and select its result manually.')
   }
   if(['failed','missing','cancelled'].includes(job.status)){
    slot[key]='';dirty();
    throw Error(title+' · '+(job.message||job.status)+'. Completed takes are safe.')
   }
   if(job.status==='done'){
    task.job='';
    const item=jobAsset(job,payload.model==='music'?audioExt:'.mp4');
    requireOk(item,'Could not read this output. Check Library.');return item
   }
   status(title+' · '+(snapshot.paused?'Paused in Queue':job.message||job.status)+' · '+Math.round(job.progress||0)+'%');
   await new Promise(resolve=>setTimeout(resolve,900))
  }
 }
 async function reference(task){
  const a=d.cast.asset;if(!a)return;
  const res=await fetch(assetURL(a.id));check(task);
  requireOk(res.ok,'Choose the character photo again.');
  const blob=await res.blob();check(task);
  requireOk(blob.size<20*1024*1024,'Choose a character image under 20 MB.');
  const encoded=await new Promise((resolve,reject)=>{
   const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('Cannot load character image.'));r.readAsDataURL(blob)
  });
  requireOk(/^data:image\/(png|jpeg|webp);base64,/.test(encoded),'Use a JPEG, PNG or WebP photo for this character.');
  return encoded
 }
 function shotPrompt(s){return [s.prompt.trim(),looks[d.style],d.cast.description.trim()].filter(Boolean).join('. ')}
 function clipLength(s){return Math.min(d.model==='wan'?8:10,Math.max(d.model==='wan'?1:4,Math.ceil(s.seconds)))}
 function addTake(s,item){
  requireOk(s.takes.length<30,'This shot already has 30 takes.');
  s.takes.push(item);s.pick=s.takes.length-1;invalidate();dirty()
 }
 async function renderSong(task,authorized){
  const song=await monitor(task,d,'pendingSong',{...d.music,authorized},'Song');
  const info=await api('director',{action:'analyze',song,bpm:d.music.bpm});check(task);
  const times=d.scenes.map(s=>fix(info.duration*s.at/d.duration));
  const spans=times.map((t,i)=>fix((times[i+1]??info.duration)-t));
  requireOk(!spans.some(n=>n<.1),'Song is shorter than expected. Detach and select it from Library for a fresh plan.');
  d.scenes.forEach((s,i)=>{s.at=times[i];s.seconds=spans[i]});
  Object.assign(d,info,{song,pendingSong:''});await checkpoint(task)
 }
 async function renderShot(task,s,photo,approvedSeconds){
  const payload={model:d.model,prompt:shotPrompt(s),camera:s.camera,ratio:d.ratio,quality:d.quality,audio:false,
   duration:approvedSeconds,steps:d.quality==='draft'?12:d.quality==='standard'?22:32,image:photo};
  const item=await monitor(task,s,'pending',payload,'Shot '+(d.scenes.indexOf(s)+1)+' of '+d.scenes.length);
  addTake(s,item);s.pending='';await checkpoint(task)
 }
 async function renderFilm(task){
  const payload={model:'montage',assets:{visuals:d.scenes.map(selected),soundtrack:[d.song]},
   ratio:d.ratio,export:d.export,style:'clean',director:{lengths:d.scenes.map(s=>s.seconds),title:d.concept.slice(0,120)}};
  const item=await monitor(task,d,'pendingExport',payload,'Final cut');
  d.pendingExport='';d.output=item;playingFinal=true;await checkpoint(task)
 }
 function estimate(shots,song,movie){
  const generated=shots.reduce((n,s)=>n+clipLength(s),0),inputs=[],rates=[];
  // Median cost per second of footage from similar local renders. No hardware
  // benchmarks are assumed, and missing samples never count as zero-cost jobs.
  if(generated)inputs.push([generated,s=>s.model===d.model&&!s.extend&&s.quality===d.quality]);
  if(song)inputs.push([d.music.duration,s=>s.model==='music'&&(s.musicModel||'music')===(d.music.musicModel||'music')&&(s.musicOperation||'generate')==='generate']);
  if(movie)inputs.push([d.duration,s=>s.model==='montage'&&s.director&&s.export===d.export]);
  for(const [seconds,matches] of inputs){
   const costs=state.jobs.filter(j=>j.status==='done'&&j.settings&&matches(j.settings)&&j.started&&j.finished>j.started)
    .slice(0,12).map(j=>(j.finished-j.started)/1000/(j.media?.duration||j.settings.duration)).filter(n=>n>0&&Number.isFinite(n)).sort((a,b)=>a-b);
   if(costs.length)rates.push(seconds*costs[Math.floor(costs.length/2)])
  }
  const time=rates.reduce((a,b)=>a+b,0),pretty=time<60?Math.ceil(time)+' s':Math.ceil(time/60)+' min';
  const eta=rates.length===inputs.length?'About '+pretty+' using past local renders':rates.length?
   'About '+pretty+' for comparable jobs only. Other stages have no history.':'No comparable jobs yet. Render one shot to calibrate timing.';
  const rate={'720':12,hd:24,uhd:80}[d.export],size=(generated*({draft:5,standard:9,high:16}[d.quality])+
   (song?d.music.duration*(d.music.format&&d.music.format!=='mp3'?2.4:.32):0)+(movie?d.duration*rate:0))/8;
  const space=Math.ceil(size+(movie?2*d.duration*rate/8:0));
  return 'ESTIMATE  ·  '+generated+' s of new footage\n'+eta+'\nApprox. '+Math.ceil(size)+' MB output, '+space+' MB including assembly space'+
    (Number.isFinite(state.free)?'  ·  '+state.free+' GiB free':'')+
    '\nVariable bitrates. Excludes queue wait, model files and AI caches. Keep at least 2 GiB free.'
 }
 async function run(mode){
  const single=mode==='shot',resume=mode==='resume',song=resume?!!d.pendingSong:!d.song&&!single,
   movie=resume?!!d.pendingExport:!single&&mode!=='song',
   shots=resume?d.scenes.filter(s=>s.pending):single?[d.scenes[which]]:mode==='song'?[]:d.scenes.filter(s=>!selected(s));
  requireOk(d.scenes.length,'Make a storyboard first.');
  requireOk(!pending()||resume,'Reconnect to the previous job first.');
  requireOk(!song||d.mode==='new'&&d.music.prompt.trim(),'Choose a track or add a music prompt.');
  requireOk(!shots.some(s=>!s||s.locked||!s.prompt.trim()||s.takes.length>=30),'Unlock the scene and check each shot prompt and take count.');
  if(!resume){
   if(song)requireOk(state.available[d.music.musicModel||'music'],'Install the selected ACE-Step model in Models first, or choose an existing song.');
   if(shots.length)requireOk(state.available[d.model],'Install '+models[d.model]+' in Models or use your own visual takes.');
   if(movie)requireOk(state.available.montage,'Install the media tools to export your music video.')
  }
  const singer=!resume&&song&&d.music.assets.reference[0];
  const approvedSeconds=shots.map(clipLength);
  const details=[];
  if(resume)details.push('Reconnect only to the saved job. No new work will be queued.');
  else details.push(estimate(shots,song,movie));
  if(song)details.push('SONG  ·  '+d.music.duration+' s  ·  '+d.music.bpm+' BPM  ·  '+(d.music.musicModel||'ACE-Step')+'\n'+d.music.prompt+'\n'+(StudioMusic.words(d.music)||'Instrumental')+
    (d.music.sections?.length?'\n'+JSON.stringify(d.music.sections,null,2):'')+
    Object.values(d.music.assets).flat().map(a=>'\nGuide · '+a.name).join(''));
  if(shots.length)details.push('VISUALS  ·  '+models[d.model]+'  ·  '+qualities[d.quality]+'  ·  '+ratios[d.ratio]+(d.cast.asset?'\nStart image · '+d.cast.asset.name:''));
  for(const s of shots)details.push('SHOT '+(d.scenes.indexOf(s)+1)+'  ·  '+clipLength(s)+' s  ·  Camera · '+cameras[s.camera]+'\n'+shotPrompt(s));
  if(movie)details.push('MP4  ·  '+sizes[d.export]+'  ·  '+ratios[d.ratio]+'  ·  '+d.duration+' s\n'+(d.song?.name||'New soundtrack')+'\n'+d.scenes.map((s,i)=>(i+1)+'. '+s.seconds+' s  ·  '+(selected(s)?.name||'New shot')).join('\n'));
  const before=d;
  if(!await approve(resume?'Reconnect to this job?':'Review local render',resume?'If it has finished, its result will be added to this draft.':
   'Queue '+[song&&'one song',shots.length&&(shots.length+' new shot'+(shots.length===1?'':'s')),movie&&'one MP4'].filter(Boolean).join(' + ')+
   '. Keep Director open. Selected takes stay unchanged unless you request a retake. Short visuals loop to fill their scene.'+
   (current()?' This project autosaves.':' Save a project first to resume after closing the app.'),details.join('\n\n'),resume?'Reconnect':'Start render'))return;
  if(before!==d)return;
  if(singer&&!await approve('Permission to use this singer?','Confirm you have permission to use this voice for the requested recording.',singer.name,'I have permission'))return;
  if(before!==d)return;
  await work('Starting…',async task=>{
   const photo=shots.length&&!resume?await reference(task):undefined;
   if(song)await renderSong(task,!!singer);
   for(const [i,s] of shots.entries())await renderShot(task,s,photo,approvedSeconds[i]);
   if(movie)await renderFilm(task);
   await refresh().catch(()=>{});
   return movie?'MP4 saved to Library. Preview the full cut or edit its scenes in Timeline.':'Ready. Review the take before continuing.'
  })
 }
 async function stop(){
  const task=running;if(!task)return;
  task.stop=true;
  status('Pausing…');
  if(task.own&&task.job)await api('cancel',{id:task.job})
 }
 async function detach(){
  if(!await approve('Detach this job?','Stop tracking this job without cancelling it. If it finishes, you can still find it in Library.','','Detach'))return;
  d.pendingSong=d.pendingExport='';for(const s of d.scenes)s.pending='';
  dirty();draw()
 }
 function complete(){return d.song&&d.scenes.length&&d.scenes.every(selected)}
 async function timeline(){
  requireOk(complete(),'Choose the song and a take for every scene before opening Timeline.');
  const old=StudioEditor.save();
  requireOk(!StudioEditor.isImporting(),'Wait for Timeline imports to finish.');
  const occupied=old.assets.visuals.length||old.assets.sound.length||old.captions.length;
  const text=group('mv-handoff',el('span','',(occupied?'This replaces the current timeline. Undo restores your previous edit. ':'')+
    'Each take becomes an editable clip with the song underneath. Shorter clips hold their final frame in Timeline. Use Export MP4 here for loops.'));
  const words=id(el('input'),'subtitles');words.type='checkbox';
  if(d.scenes.some(s=>s.cue.trim())){
   const choice=el('label');choice.append(words,el('span','','Create subtitles from lyric cues'));
   text.append(choice,hint('Subtitles use approximate scene boundaries. Adjust their timing in Timeline.'))
  }
  if(!await approve('Edit scenes in Timeline?',text,'','Open Timeline'))return;
  requireOk(JSON.stringify(old)===JSON.stringify(StudioEditor.save()),'Timeline changed. Review the current edit first.');
  const captions=[];
  const visuals=d.scenes.map((s,i)=>{
   // Quantize absolute cuts once to avoid accumulating one-frame errors.
   const first=Math.round(s.at*30),last=i===d.scenes.length-1?Math.ceil(d.duration*30):Math.round((s.at+s.seconds)*30);
   const seconds=Math.max(3,last-first)/30;
   if(words.checked&&s.cue.trim())captions.push({text:s.cue.trim(),at:first/30,seconds,style:'subtitle',animation:'fade'});
   return {...selected(s),seconds,muted:true}
  });
  const assets={visuals,sound:[{...d.song,seconds:d.duration,at:0,fadeIn:0,fadeOut:0,role:'music'}]};
  StudioEditor.applyDraft({assets,captions,ratio:d.ratio,export:d.export,fit:'fill',fps:30,transition:'cut'});
  close();switchTool('editor');choose(null);dirty()
 }
 const getIn=(node,key)=>node.querySelector('#mv-'+key);
 const two=i=>String(i).padStart(2,'0'),stamp=t=>Math.floor(t/60)+':'+two(Math.floor(t%60));
 const symbol=(n,name,title)=>{
  n.prepend(glyph(name));
  if(title){n.title=title;n.setAttribute('aria-label',title)}
  return n
 };
 function textButton(text,key,f,icon,title){
  const b=action(text,key,f);b.className='mv-link';return icon?symbol(b,icon,title):b
 }
 function segmented(label,choices,active,choose){
  const box=group('mv-tabs');box.setAttribute('role','group');box.setAttribute('aria-label',label);
  for(const [key,text] of Object.entries(choices)){
   const b=action(text,key,()=>choose(key));
   b.setAttribute('aria-pressed',String(active===key));box.append(b)
  }
  return box
 }
 function soundtrack(){
  const tabs=segmented('Soundtrack source',{new:'Create song',existing:'Existing song'},d.mode,
   mode=>mode!==d.mode&&replaceSource(()=>{d.mode=mode;d.music=cleanMusic()}));
  const out=group('mv-source'),head=row(el('strong','','Soundtrack'),tabs);
  if(d.mode==='new'&&!d.song){
   const copy=textButton('Copy from Music','copy',async()=>{
    requireOk(drafts.music,'Open Music Studio and prepare your song settings before copying.');
    const song=await toolPayload('music');
    requireOk(!song.musicOperation||song.musicOperation==='generate','Finish the edit in Music Studio, then choose the song from Library.');
    await replaceSource(()=>{d.music=cleanMusic(song)});
    status('Copied your song settings. Your original Music draft is unchanged.')
   },'copy');
   head.append(copy);
   const prompt=input('music','Describe the sound, instruments and vocals…',d.music.prompt,v=>d.music.prompt=v,2400,2);
   prompt.setAttribute('aria-label','Music prompt');
   const timing=row(field('Length · s',number('length',d.music.duration,10,300,v=>d.music.duration=v)),
    field('BPM',number('tempo',d.music.bpm,30,240,v=>d.music.bpm=v)));
   if(d.scenes.length){
    getIn(timing,'length').disabled=getIn(timing,'tempo').disabled=true;
    timing.title='Clear scenes to change the song length or tempo.'
   }
   out.append(head,group('mv-source-input',prompt,timing));
   if(d.music.musicModel||d.music.vocalStyle)out.append(hint([d.music.musicModel||'ACE-Step',d.music.vocalStyle,d.music.delivery,d.music.format].filter(Boolean).join(' · ')))
  }else{
   out.append(head);
   if(d.song)out.append(row(glyph('music'),el('strong','mv-filename',d.song.name)));
   if(d.mode==='existing'){
    const manual=number('manual',d.manual,0,240,v=>{if(v>0&&v<30){get('manual').value=d.manual;throw Error('Use 0 or 30–240 BPM.')}d.manual=v});
    const files=row(symbol(action('Import audio','upload',()=>chooseFile(audioExt,existing)),'folder'),library('song',audioExt,existing));
    out.append(group('mv-source-input',files,field('BPM · 0 for auto',manual)))
   }else out.append(action('Start another song','another',()=>replaceSource(()=>{d.music=cleanMusic()})))
  }
  if(!d.scenes.length&&d.song)out.append(player.wave);
  return out
 }
 function lyricField(){
  const advanced=d.music.musicMode==='advanced'&&d.music.sections?.length;
  const box=el('details','mv-words'),summary=el('summary');
  const count=hint('');
  function label(){count.textContent=advanced?advanced+' sections':d.music.lyrics.trim()?d.music.lyrics.trim().split(/\n+/).length+' lines':'Optional'}
  label();summary.append(glyph('music'),el('span','','Song lyrics'),count,glyph('right'));box.append(summary);
  if(advanced)box.append(el('p','mv-lines',StudioMusic.words(d.music)),hint('To change the arrangement, edit the sections in Music and copy them again.'));
  else{
   const words=input('lyrics','[Verse]\nPaste lyrics for scene cues…',d.music.lyrics,v=>{d.music.lyrics=v;label()},6000,5);
   words.setAttribute('aria-label','Song lyrics');box.append(words);
   if(d.scenes.length)box.append(hint('Replan to replace all cues. For a single line, edit its scene.'))
  }
  return box
 }
 function character(){
  const cast=el('details','mv-cast');
  cast.open=!!(d.cast.description||d.cast.asset);
  cast.append(el('summary','',d.cast.name||'Recurring character'),
   field('Saved character',select('profile',{'':'Custom',...Object.fromEntries(profiles.map((p,i)=>['c'+i,p.name]))},'',
    v=>{d.cast=castEntry(v?profiles[+v.slice(1)]:null);draw()})),
   field('Add to every new shot',input('description','Describe the character',d.cast.description,v=>d.cast.description=v,800,3)),
   row(action('Start image','photo',()=>chooseFile(images,a=>{d.cast.asset=a})),
    d.cast.asset&&action('Remove','unphoto',()=>{d.cast.asset=null;dirty();draw()})));
  if(d.cast.asset)cast.append(hint(d.cast.asset.name+' · First frame of each new shot.'));
  return cast
 }
 function art(i,style=d.style){
  const image=el('img','mv-art');image.src='/director-art.svg#shot'+i;image.alt='';image.draggable=false;image.dataset.style=style;return image
 }
 function setStyle(key){
  d.style=key;dirty();
  for(const b of modal.querySelectorAll('.mv-styles button'))b.setAttribute('aria-pressed',String(b.dataset.value===key));
  get('style').value=key;
  for(const n of modal.querySelectorAll('.mv-placeholder .mv-art,.mv-reel .mv-art'))n.dataset.style=key;
  status(d.scenes.length?'New takes will use '+styles[key]+'. Existing files are unchanged.':'Visual style · '+styles[key])
 }
 function direction(){
  const idea=field('Video idea',input('concept','Describe the story, subject and setting…',d.concept,v=>d.concept=v,900,3));
  idea.classList.add('mv-concept');
  const cards=group('mv-styles');
  const more=select('style',styles,d.style,setStyle);more.setAttribute('aria-label','Visual style');
  for(const key of ['cinema','neon','mono']){
   const b=action('','style-'+key,()=>setStyle(key));
   b.dataset.value=key;b.setAttribute('aria-pressed',String(d.style===key));b.append(art(2,key),el('span','',styles[key]));cards.append(b)
  }
  const style=group('mv-look',row(el('strong','','Visual style'),more),cards);
  const planning=el('details','mv-advanced');
  planning.append(el('summary','','Planner & structure'),
    row(prefs('preset','Structure',presets),field('Scenes',number('count',d.count,1,24,v=>d.count=v))),
    field('Planner',select('planner',Object.fromEntries(Object.entries(planners).map(([k,v])=>[k,v+(k!=='offline'&&!state.available[k]?' · Not installed':'')])),d.planner,v=>d.planner=v)),
    hint('Plan up to 24 scenes. Song cues follow approximate beat boundaries.'));
  return group('mv-direction',idea,lyricField(),style,planning)
 }
 function configuration(){
  const out=group('mv-settings',el('strong','','Render settings'),
    row(prefs('model','Video model',models),prefs('quality','Quality',qualities)),
    field('Export size',select('export',sizes,d.export,v=>{if(v!==d.export){d.export=v;invalidate();draw()}})),
    hint('New takes use the selected model, quality and visual style. Existing takes stay in your project.'),
    textButton('Done','doneSettings',()=>{settings=false;updateInspector()},'check'));
  return out
 }
 function cut(s,i,end){
  const other=d.scenes[i+1],last=other.at+other.seconds;
  if(end<=s.at+.099||end>=last-.099){get('end').value=fix(s.at+s.seconds);throw Error('Leave at least 0.1 seconds on either side of a cut.')}
  s.seconds=fix(end-s.at);other.at=end;other.seconds=fix(last-end);invalidate();dirty();draw()
 }
 // Manual transfer only. This panel never sends paths, audio, project fields,
 // or account configuration to the connector or persists any provider state.
 function syncPanel(s){
  const area=el('details','mv-sync'),title=el('summary','','Lip sync · Optional cloud workflow');
  area.append(title);
  if(!d.song||s.locked||s.seconds>30){
   area.append(hint(!d.song?'Render the soundtrack first.':s.locked?'Unlock this scene to add another take.':'Choose a scene of 30 seconds or less.'));return area
  }
  const original=d.song,choices=[original,...state.jobs.filter(j=>!j.hiddenLibrary).map(j=>jobAsset(j,audioExt)).filter(a=>a&&a.id!==original.id)];
  const sel=select('sync-source',Object.fromEntries(choices.map((a,i)=>[i,i?a.name:'Soundtrack · '+a.name])),0,()=>{});
  const message=id(hint(''), 'sync-result');message.setAttribute('role','status');
  const folder=action('Open Exports','sync-folder',()=>api('folder',{exports:true}));folder.hidden=true;
  const clip=action('Export cue WAV','sync-export',async()=>{
   const source=choices[+sel.value];
   if(!await approve('Export a local audio cue?','Save a mono WAV in Exports for this scene. Nothing is uploaded.',
     source.name+'\n'+s.at+' – '+fix(s.at+s.seconds)+' s','Save WAV'))return;
   clip.disabled=true;
   try{
    const result=await api('director',{action:'cue',source,at:s.at,seconds:s.seconds,confirmed:true});
    message.textContent='Saved to Exports · '+result.name;folder.hidden=false
   }finally{clip.disabled=false}
  });
  const provider=action('Higgsfield tools','sync-provider',async()=>{
   requireOk(!window.VGOffline?.(),'Offline mode is on. You can still export a cue or import a take.');
   if(!await approve('Review Higgsfield lip sync tools?',
    'Higgsfield is a cloud service. It may charge credits for each request. Only continue with permission to use the voice and likeness.',
    'No media or project details are attached. Choose what to share in your account. Review the inputs and price before confirming a provider request.','I have permission'))return;
   requireOk(!window.VGOffline?.(),'Offline mode is on. No request was sent.');
   pause();window.openConnectors('higgsfield','','lip-sync')
  });
  area.append(hint('1 · Export the scene from the song or a full-length vocal stem aligned to it.'),
   field('Audio source',sel),row(clip,folder),message,
   hint('2 · Add the cue and an authorized portrait in your Higgsfield account. Use Intone or a lip sync tool if available. Cloud processing and credit charges apply. Singing results may vary.'),
   provider,hint('3 · Download the synced video from your provider, then add it as a take. The original song stays in the mix.'),
   action('Import synced take','sync-import',()=>chooseFile('.mp4,.mov,.webm,.mkv,.m4v,.avi',a=>addTake(s,a))));
  return area
 }
 function scenePanel(s,i){
  const next=d.scenes[i+1],chosen=selected(s),end=fix(s.at+s.seconds);
  const timing=field('Cut out · s',number('end',end,fix(s.at+.1),next?fix(next.at+next.seconds-.1):end,n=>cut(s,i,n),.001));
  const fixed=!next||s.locked||next.locked;getIn(timing,'end').disabled=fixed;
  const body=group('mv-shot',
   row(el('strong','',stamp(s.at)+' – '+stamp(end)),hint(s.seconds+' s'),
    action(s.locked?'Unlock':'Lock','lock',()=>{s.locked=!s.locked;dirty();draw()},false,!chosen)),
   field('Scene prompt',input('prompt','Camera, subject and action…',s.prompt,v=>{s.prompt=v;player.updateText()},1200,3)),
   row(field('Camera',select('camera',cameras,s.camera,v=>s.camera=v)),field('Section',input('section','Hook',s.section,v=>{
    s.section=v;get('card'+i).querySelector('strong').textContent=v||'Scene';player.updateText()
   },45))),
   field('Lyric cue',input('cue','Optional lyric for this scene',s.cue,v=>{s.cue=v;player.updateText()},500)),
   row(timing,action('Snap to beat','snap',()=>cut(s,i,fix(d.offset+Math.round((end-d.offset)*d.bpm/60)*60/d.bpm)),false,fixed||!d.bpm)));
  if(chosen){
   const takes=select('take',Object.fromEntries(s.takes.map((t,j)=>[j,'Take '+(j+1)+' · '+t.name])),s.pick,v=>{s.pick=+v;invalidate();draw()});
   takes.setAttribute('aria-label','Selected take');
   body.append(takes,hint(s.locked?'This take and cut are locked.':'Prompt and camera edits apply to your next take.'))
  }
  body.append(row(symbol(action('Import','add',()=>chooseFile(visualExt,a=>addTake(s,a)),false,s.locked),'folder'),
    library('visual',visualExt,a=>{addTake(s,a);draw()})));
  if(s.locked)for(const n of body.querySelectorAll('input,textarea,select'))n.disabled=true;
  body.append(syncPanel(s));return body
 }
 function updateInspector(retain=false){
  const out=get('left'),scroll=retain?get('scroll')?.scrollTop:0;
  const oldFocus=document.activeElement?.id;
  const scene=d.scenes[which],inScene=tab==='scene'&&scene;
  const tabs=segmented('Inspect',{direction:'Direction',sceneTab:'Scene '+two(which+1)},inScene?'sceneTab':'direction',
    key=>{pause();settings=false;tab=key==='sceneTab'?'scene':'direction';updateInspector()});
  if(!scene)getIn(tabs,'sceneTab').disabled=true;
  const wrapper=id(group('mv-scroll'),'scroll');
  const buttons=group('mv-bottom');
  if(settings)wrapper.append(configuration());
  else if(tab==='song'&&scene)wrapper.append(soundtrack(),lyricField(),textButton('Back to direction','songDone',()=>{tab='direction';updateInspector()},'left'));
  else if(inScene){
   wrapper.append(scenePanel(scene,which),character());
   buttons.append(symbol(action(selected(scene)?'Retake scene':'Render scene','shot',()=>run('shot'),false,scene.locked),'stars'))
  }else{
   wrapper.append(direction(),character());
   if(scene)wrapper.append(action('Clear scenes','clear',async()=>{
    if(await approve('Clear storyboard?','Remove the scene plan and selections. Files are kept.','','Clear scenes')){resetPlan();dirty();draw()}
   }));
   buttons.append(symbol(action(scene?'Replan scenes':'Plan scenes',scene?'plan':'start',plan),'stars'))
  }
  out.replaceChildren();
  if(!settings&&tab!=='song')out.append(tabs);
  out.append(wrapper);if(buttons.childElementCount)out.append(buttons);
  get('settings').setAttribute('aria-pressed',String(settings));
  wrapper.scrollTop=scroll||0;
  if(oldFocus?.startsWith('mv-')&&out.contains($(oldFocus)))$(oldFocus)?.focus({preventScroll:true})
 }
 function placeholder(s,i){
  const box=group('mv-placeholder',art(s?i%6:2));
  if(s){
   box.append(group('mv-shot-note',el('span','','Prompt preview  ·  '+two(i+1)),el('strong','',s.section||'Scene'),el('p','',s.prompt)))
  }else{
   const ideas=group('mv-ideas');
   for(const [key,style,story] of [
    ['travel','cinema','A red coupe follows the coastal highway at sunset, racing through a neon tunnel into the city lights.'],
    ['concert','performance','A rooftop concert spills into the city at midnight.'],
    ['visualizer','abstract','Liquid chrome spirals around a glowing amber sun.']
   ]){
    const b=action(presets[key],'idea-'+key,async()=>{
     if(d.concept&&!await approve('Use this preset?','This replaces your story, structure and visual style. The song stays the same.',story,'Use preset'))return;
     Object.assign(d,{preset:key,style,concept:story});settings=false;tab='direction';dirty();draw();get('concept').focus()
    });
    b.title=story;ideas.append(b)
   }
   box.append(el('span','mv-example','Sample artwork'),group('mv-idea-bar',el('strong','','Try a video idea'),ideas))
  }
  return box
 }
 function revealCard(){
  const card=get('card'+which);if(!card)return;
  const strip=card.parentNode,left=card.offsetLeft;
  if(left<strip.scrollLeft||left+card.offsetWidth>strip.scrollLeft+strip.clientWidth)
   strip.scrollLeft=Math.max(0,left-(strip.clientWidth-card.offsetWidth)/2)
 }
 function mark(i,edit=false){
  if(!d.scenes[i])return;
  which=i;
  if(edit){tab='scene';settings=false}
  for(const card of modal.querySelectorAll('.mv-reel>button'))card.setAttribute('aria-pressed',String(card.id==='mv-card'+i));
  if(!settings&&(edit||tab==='scene'))updateInspector();
  else if(get('sceneTab'))get('sceneTab').textContent='Scene '+two(i+1);
  revealCard();checkMove()
 }
 function chooseShot(i){
  pause();which=i;tab='scene';settings=false;
  if(playingFinal){playingFinal=false;draw();return}
  player.seekScene(i);mark(i,true)
 }
 function movable(i){return !!d.scenes[i]&&!d.scenes[i].locked&&!d.scenes[which].locked}
 function checkMove(){
  if(get('earlier')){get('earlier').disabled=!movable(which-1);get('later').disabled=!movable(which+1)}
 }
 function move(delta){
  const j=which+delta;if(!movable(j))return;
  const a=d.scenes[which],b=d.scenes[j];
  // Visual decisions move together. Lyrics and cut times belong to the song.
  for(const key of ['prompt','camera','takes','pick'])[a[key],b[key]]=[b[key],a[key]];
  which=j;invalidate();dirty();draw();status('Moved visuals to scene '+two(j+1)+'. Lyrics and timing stayed in place.')
 }
 function thumb(s,i){
  const item=selected(s);
  if(!item)return art(i%6);
  const video=!fits(item,images);
  const poster=video&&item.id.startsWith('job.')&&state.jobs.some(j=>'job.'+j.id===item.id&&j.thumb);
  const n=el(video&&!poster?'video':'img','mv-still');
  if(n.tagName==='VIDEO'){n.muted=true;n.playsInline=true;n.preload='metadata'}
  else{n.alt='';n.loading='lazy'}
  n.onerror=()=>{if(n.isConnected)n.replaceWith(glyph(video?'film':'image'))};
  n.src=poster?'/poster/'+item.id.slice(4):assetURL(item.id);return n
 }
 function board(){
  if(!d.scenes.length)return group('mv-board mv-empty',soundtrack());
  const strip=group('mv-reel');
  d.scenes.forEach((s,i)=>{
   const b=action('','card'+i,()=>chooseShot(i)),item=selected(s);
   const meta=s.pending?'Queued':s.locked?'Locked':item?'Take '+(s.pick+1):'Prompt';
   b.setAttribute('aria-pressed',String(i===which));b.title='Scene '+(i+1)+' · '+(s.section||'Scene')+' · '+meta;
   b.setAttribute('aria-label',b.title+' · '+s.seconds+' seconds');
   const picture=group('mv-thumb',thumb(s,i),el('span','mv-n',two(i+1)),el('span','mv-duration',s.seconds+'s'));
   if(!item||s.pending||s.locked)picture.append(el('span','mv-badge',meta));
   b.append(picture,row(el('strong','',s.section||'Scene'),hint(stamp(s.at))));strip.append(b)
  });
  const arrange=textButton(arranging?'Done':'Arrange','arrange',()=>{arranging=!arranging;draw()},'sliders');
  arrange.setAttribute('aria-pressed',String(arranging));
  const head=row(el('strong','','Scenes'),hint(d.scenes.length),el('span','mv-method',d.method),el('span','mv-space'));
  head.classList.add('mv-strip-head');
  if(arranging)head.append(textButton('Earlier','earlier',()=>move(-1),'left'),textButton('Later','later',()=>move(1),'right'));
  else if(!d.song)head.append(textButton('Render song','renderSong',()=>run('song'),'music'));
  head.append(arrange,textButton('Library','library',()=>{
   chooseShot(which);
   const field=get('visual');field.scrollIntoView({block:'nearest'});field.focus();
   if(field.disabled)status(d.scenes[which].locked?'Unlock this scene before adding a take.':'No visuals in Library. Import a clip or image instead.');
   else try{field.showPicker?.()}catch{}
  },'grid'));
  const song=textButton(d.song?.name||'Song draft','trackSettings',()=>{pause();tab='song';settings=false;updateInspector()},'music');
  song.title='Soundtrack settings · '+(d.song?.name||'Song draft');
  const sound=group('mv-sound',song,hint(d.bpm+' BPM'),player.wave,hint(stamp(d.duration)));
  return group('mv-board',head,strip,sound)
 }
 function draw(){
  const scroll=get('scroll')?.scrollTop||0,offset=modal.querySelector('.mv-reel')?.scrollLeft||0;
  dispose();
  if(playingFinal)which=0;
  const busy=blocked(),hasScenes=d.scenes.length>0;
  const save=action('Save project','save',async()=>{
    if(current())await saveProject('snapshot');
    else{
     const name=input('name','Project name',d.concept.slice(0,60)||'Music video',()=>{},60);
     if(!await approve('Save project?',field('Project name',name),'','Save'))return;
     requireOk(name.value.trim(),'Choose a project name.');await saveProject('create',name.value.trim())
    }
    draw();status('Project saved.')
   },false,!!running||!!pending());
  const header=group('mv-head',id(el('h2','','Music video'),'title'),el('span','mv-sub','Director Studio'),el('span','mv-space'),
   symbol(save,'save','Save project'),
   textButton('Settings','settings',()=>{pause();settings=!settings;updateInspector()},'sliders','Render settings'),
   hasScenes&&symbol(action('Open in Timeline','timeline',timeline,false,!complete()),'timeline'),
   hasScenes&&symbol(action(complete()?'Export MP4':'Make video','run',()=>run('all'),true),'montage'),
   action(embedded()?'Quick montage':'Close','close',close,false,!!running));
  if(hasScenes&&!complete())getIn(header,'timeline').title='Choose a song and a take for every scene first.';
  if(busy)for(const b of header.querySelectorAll('button:not(#mv-close)'))b.disabled=true;
  player=DirectorPlayer.create({draft:d,index:which,final:playingFinal,placeholder,onStatus:status,
   onScene:i=>mark(i),onRatio:value=>{d.ratio=value;invalidate();dirty()},
   onFinal:on=>{playingFinal=on;draw()},onEdit:chooseShot});
  const left=id(group('mv-config'),'left'),main=id(board(),'right');
  const body=group('mv-body',left,player.view,main);body.inert=busy;
  left.addEventListener('focusin',pause);
  const foot=group('mv-foot');
  const progress=id(el('span','',pending()?'A saved render is awaiting review.':d.warning||(
   hasScenes?d.scenes.filter(selected).length+' / '+d.scenes.length+' scenes ready · '+models[d.model]+' · '+sizes[d.export]:
   'Start with a song and a video idea. Review the plan before generating.')),'status');
  progress.setAttribute('role','status');foot.append(progress);
  if(running)foot.append(action('Stop','stop',stop));
  else if(pending())foot.append(action('Detach','detach',detach),action('Reconnect','resume',()=>run('resume'),true));
  else foot.append(hint(current()?'Project autosave on':'Local draft'));
  modal.replaceChildren(header,body,foot);updateInspector();
  if(playingFinal||!hasScenes)get('scroll').scrollTop=scroll;
  const strip=modal.querySelector('.mv-reel');if(strip)strip.scrollLeft=offset;
  checkMove();revealCard()
 }
 async function open(job,{embedded:mount=false}={}){
  const item=job&&jobAsset(job,audioExt);
  if(job&&!item)return notice('Choose a finished soundtrack first.');
  if(embedded()&&view!=='create')openView('create');
  if(!modal.open){
   if(mount){
    popup.removeAttribute('id');modal=inline;inline.id='mv-director';inline.open=true;inline.setAttribute('open','')
   }
   settings=false;arranging=false;
   draw();
   if(!mount)modal.showModal();
   revealCard()
  }
  if(item&&item.id!==d.song?.id){
   if(blocked())return status('Reconnect or detach the current job before changing the soundtrack.',true);
   await existing(item)
  }
  try{
   profiles=(await api('projects',{action:'profiles',kind:'character'})).items.map(castEntry);
   const list=get('profile');if(list&&modal.open){
    list.length=1;profiles.forEach((p,i)=>list.add(new Option(p.name,'c'+i)))
   }
  }catch{status('Saved characters are unavailable. Add your own direction below.',true)}
 }
 async function fromAssistant(actions){
  requireOk(!running&&!pending(),'Reconnect or detach your Director job first.');
  const end=actions.at(-1),isNew=end.source==='new',before=d;
  requireOk(isNew||d.song,'Choose a soundtrack in Director first, then request this plan again.');
  if((d.song&&isNew||d.scenes.length||d.music.prompt||d.concept)&&!await approve('Replace the Director draft?',
   'This replaces the current storyboard and selections. Existing files are kept.','','Replace draft'))return false;
  const next=clean({...end,count:end.scenes,music:isNew?actions[0]:d.music,mode:isNew?'new':'existing',
   song:isNew?null:d.song,manual:isNew?0:d.manual,cast:d.cast});
  const start=JSON.stringify(d),project=current();
  const planned=await makePlan(next,actions.filter(a=>a.type==='scene'));
  requireOk(d===before&&!running&&current()===project&&JSON.stringify(d)===start,'The Director draft changed. Please review again.');
  load(planned);dirty();await open();status('Assistant draft ready. Check the scene prompts before starting a render.');return true
 }
 return {open,save,load,fromAssistant,referencedMedia,pause,leave:close}
})();
