'use strict';
// Only these controls can be reached from a suggestion. Provider text is always inert.
(() => {
 const providers={local:'Local',...StudioCloud.names};
 const cloudModels=StudioCloud.catalog;
 const nav={models:'Models',keys:'Cloud API keys',projects:'Projects',library:'Library',queue:'Render queue',
  storyboard:'Storyboard',characters:'Characters',status:'Studio status',connectors:'Connectors',director:'Music Video Director'};
 const tools=['video','image','editor','edit','music','montage','narrate','voice','faces','reference','mesh'];
 const label=k=>nav[k]||notes[k]?.[0]||k;
 const one=(...values)=>v=>values.includes(v);
 const range=(a,b,int=false)=>v=>Number.isFinite(v)&&v>=a&&v<=b&&(!int||Number.isInteger(v));
 const str=(n,empty=false)=>v=>typeof v==='string'&&v.length<=n&&(empty||v.trim().length>0);
 const bool=v=>typeof v==='boolean', ratioOK=one('wide','square','tall'),volume=range(0,200);
 const transition=one('cut','fade','fadeblack','fadewhite','wipeleft','wiperight','wipeup','wipedown','slideleft','slideright','slideup','slidedown','smoothleft','smoothright','circleopen','circleclose','radial','pixelize','zoomin','dissolve','hblur','fadegrays','diagtl','vertopen','rectcrop','hlslice','squeezeh','hlwind','wipetr');
 const color=v=>typeof v==='string'&&(v==='transparent'||/^#[0-9a-f]{6}$/i.test(v));
 const duck=one('off','gentle','balanced','deep'),index=range(1,24,true),track=one('visuals','sound');
 const percent=range(0,100),magnify=range(100,400);
 const points=keys=>Array.isArray(keys)&&keys.length>0&&keys.length<=12&&keys.every((k,i)=>
  k&&typeof k==='object'&&Object.keys(k).length===4&&percent(k.at)&&percent(k.x)&&percent(k.y)&&magnify(k.zoom)&&
  (!i||k.at>keys[i-1].at));
 const family=v=>typeof v==='string'&&/^[\p{L}\p{M}\p{N} ._'&()+-]{1,100}$/u.test(v)&&/[\p{L}\p{N}]/u.test(v)&&!/^u[a-f0-9]{64}$/i.test(v);
 const rules={
  open:{target:one(...tools,...Object.keys(nav))},theme:{mode:one('light','dark')},project:{name:str(60)},
  video:{prompt:str(2400),negative:str(1600,true),model:one('wan','h3'),ratio:ratioOK,quality:one('draft','standard','high'),
   duration:range(1,300,true),steps:range(8,80,true),seed:range(0,4294967295,true),export:one('original','hd','uhd'),audio:bool},
  image:{prompt:str(2400),negative:str(1200,true),ratio:ratioOK},
  music:{prompt:str(2400),lyrics:str(6000,true),duration:range(10,300,true),bpm:range(30,240,true),
   language:one('en','es','de','fr','it','ja','ko','zh','pt','ru','unknown'),timesignature:one(2,3,4,6),
   keyscale:v=>typeof v==='string'&&/^(C#?|D|Eb?|F#?|G|Ab?|Bb?) (major|minor)$/.test(v),seed:range(0,4294967295,true)},
  narrate:{script:str(5000),speed:range(60,180,true),speakerIndex:range(0,128,true)},
  mesh:{method:one('silhouette','triposr','triposg','hunyuan','hunyuan2','hunyuan21'),detail:one('draft','standard','high'),
   layout:one('single','pair','triple','strip','grid'),texture:bool,finish:one('matte','gloss','metal'),
   rig:one('none','spine'),motion:one('still','turn','sway'),seed:range(0,4294967295,true)},
  timeline:{ratio:ratioOK,export:one('720','hd','uhd'),fps:one(24,25,30,60),fit:one('fit','fill'),
   transition,overlap:range(.1,2),
   masterVolume:volume,muted:bool,duckLevel:one("off","gentle","balanced","deep"),denoise:bool,sharpen:bool,stabilize:bool,interpolate:bool},
  beat_sync:{index:range(1,8,true),beats:one(1,2,4,8,16),bpm:range(15,760)},
  motion:{index,preset:one('push','pull','right','left','reset'),zoom:magnify,easing:one('smooth','linear'),keyframes:points},
  smart_audio:{index:range(1,8,true),level:duck},
  trim_silence:{index,track,threshold:range(-65,-15),pause:range(.2,5),padding:range(0,.5)},
  caption:{text:str(500),at:range(0,1800),seconds:range(.05,1800),font:family,x:percent,y:percent,size:range(2,25),
   outline:range(0,10),shadow:range(0,10),stroke:color,boxColor:color,box:bool,bold:bool,italic:bool,style:one('subtitle','title','top'),
   animation:one('none','fade','rise','pop','slide','drop','zoom','bounce','spin','typewriter','focus','tracking','flip','stamp','swing','elastic','drift','wipe','words','pulse'),color},
  clip:{track:one('visuals','sound'),index:range(1,24,true),volume,muted:bool,look:one('none','mono','vivid','warm','cool','cinema','vintage'),
   speed:range(.25,4),seconds:range(.1,1800),trim:range(0,86400),transition:v=>v==='inherit'||transition(v),
   overlap:range(.1,2),role:one('music','dialogue','effects'),clean:bool,fadeIn:range(0,15),fadeOut:range(0,15)},
  render:{target:one('video','image','editor','music','narrate','mesh')},
  scene:{index,prompt:str(1200),section:str(45),cue:str(500)},
  director:{source:one('new','current'),concept:str(900),scenes:index,model:one('wan','h3'),
   preset:one('story','concert','travel','visualizer'),
   style:one('cinema','performance','narrative','dream','animation','abstract','neon','mono'),
   ratio:ratioOK,quality:one('draft','standard','high'),export:one('720','hd','uhd')},
  sequence:{source:one('new','last')}
 };
 const clone=x=>JSON.parse(JSON.stringify(x));
 const verify=(ok,msg='This proposal uses an unsupported control. Ask for a smaller change.')=>{if(!ok)throw Error(msg)};
 function validate(actions){
  verify(Array.isArray(actions)&&actions.length<=12);
  for(const a of actions){
   verify(a&&typeof a.type==='string'&&Object.hasOwn(rules,a.type));
   const fields=rules[a.type], keys=Object.keys(a).filter(k=>k!=='type');
   verify(keys.length&&keys.every(k=>Object.hasOwn(fields,k)&&fields[k](a[k])));
   if(a.type==='caption')verify(a.text);
   if(a.type==='clip'){
    verify(a.track&&a.index&&keys.length>2);
    const excluded=a.track==='sound'?['transition','look','overlap']:['role','clean'];
    verify(!keys.some(k=>excluded.includes(k)),'Choose a compatible track for these clip settings.');
   }
   if(a.type==='motion')verify(a.index&&(a.keyframes?!a.preset&&a.zoom===undefined:!!a.preset)&&(a.preset!=='reset'||a.zoom===undefined));
   if(a.type==='beat_sync')verify(a.index&&a.beats);
   if(a.type==='smart_audio')verify(a.index&&a.level);
   if(a.type==='trim_silence')verify(a.index&&a.track);
  }
  for(const type of ['open','project','render'])verify(actions.filter(a=>a.type===type).length<2,'Ask for one '+type+' action at a time.');
  if(actions.some(a=>['director','scene'].includes(a.type))){
   const end=actions.at(-1),isNew=end.source==='new';
   verify(end.type==='director'&&end.source&&end.concept&&end.scenes);
   if(isNew)verify(actions[0].type==='music'&&actions[0].prompt);
   const steps=actions.slice(isNew?1:0,-1);
   verify(steps.every(a=>a.type==='scene'&&a.index&&a.index<=end.scenes&&a.prompt)&&new Set(steps.map(a=>a.index)).size===steps.length)
  }
  if(actions.some(a=>a.type==='sequence')){
   const end=actions.at(-1),videos=actions.filter(a=>a.type==='video');
   verify(end.type==='sequence'&&actions.slice(0,-1).every(a=>['video','timeline','clip','caption','motion'].includes(a.type)));
   verify(end.source==='new'?videos.length===1&&videos[0].prompt:!videos.length);
   verify(actions.every(a=>a.type==='motion'?a.index===1:a.type!=='clip'||(a.track==='visuals'&&a.index===1)),'This edit can only use the generated clip.');
  }
 }
 function videoDraft(){
  const v={model:model(),ratio,audio:$('audio').checked,export:$('exportSize').value,tuning:VideoTuning.read()};
  for(const id of ['duration','prompt','negative','quality','seed','steps','shots'])v[id]=$(id).value;
  return v
 }
 const panelValues=k=>Object.fromEntries(Object.entries(drafts[k]||{}).map(([key,n])=>[key,n.value]));
 const systemSpeech=s=>s.operation==='speak'&&!s.useProfile;
 const voices=()=>Array.from($('creative-speaker')?.options||[],o=>o.value).slice(0,129);
 function capture(){
  return {project:window.projectId,video:videoDraft(),image:StudioCreative.save('image'),editor:StudioEditor.save(),
   narrate:StudioCreative.save('narrate'),music:panelValues('music'),mesh:panelValues('mesh'),director:window.StudioDirector?.save(),
   guide:attachments.music?.source.items[0],picture:attachments.mesh?.source.items[0],
   singer:attachments.music?.reference?.items[0],backing:attachments.music?.backing?.items[0],
   singerApproved:!!$('music-authorized')?.checked,
   theme:document.documentElement.dataset.theme,frame,reuse}
 }
 function unchanged(before){
  const after=capture();
  return before.frame===after.frame&&before.reuse===after.reuse&&before.project===after.project&&before.theme===after.theme&&
   before.guide===after.guide&&before.picture===after.picture&&
   before.singer===after.singer&&before.backing===after.backing&&before.singerApproved===after.singerApproved&&
   ['video','image','editor','music','narrate','mesh','director'].every(k=>JSON.stringify(before[k])===JSON.stringify(after[k]));
 }
 let families=[];
 const refreshFonts=async()=>{
  families=await StudioEditor.assistantFonts();
  return families;
 };
 function context(s){
  const v=s.video, t=s.editor;
  return {tool:view==='library'?'library':tool,prompt:view==='library'?'':tool==='image'?s.image.prompt:tool==='video'?v.prompt:tool==='music'?s.music.prompt||'':'',
   available:Object.keys(state.available).filter(k=>state.available[k]),project:!!s.project,
   lastVideo:!!previousSource(s),
   music:{duration:+s.music.duration||30,bpm:+s.music.bpm||120,
    hasLyrics:s.music.musicMode==='advanced'?!!s.music.sections?.some(row=>row.lyrics?.trim()):!!s.music.lyrics,guide:!!s.guide},
   mesh:{method:s.mesh.method||'silhouette',detail:s.mesh.detail||'standard',picture:!!s.picture},
   narrate:{speed:s.narrate.speed,systemSpeech:systemSpeech(s.narrate),voices:Math.max(0,voices().length-1)},
   video:{model:v.model,ratio:v.ratio,duration:+v.duration,quality:v.quality},
   timeline:{visuals:t.assets.visuals.length,sound:t.assets.sound.length,captions:t.captions.length,transition:t.transition,ratio:t.ratio,
    visualKinds:t.assets.visuals.map(v=>/\.(png|jpe?g|webp)$/i.test(v.name)?'image':'video'),
    soundRoles:t.assets.sound.map(s=>s.role||'dialogue'),
    fonts:families.filter(f=>family(f.name)&&(provider==='local'||!/^u[0-9a-f]{64}$/i.test(f.key))).slice(0,48).map(f=>f.name)}}
 }
 // An overlap normally shortens the timeline. Keep the middle of a requested
 // transition on the detected beat, using only footage available before sync.
 function alignTransitions(draft,grid){
  const notes=[];
  for(let i=1;i<grid.starts.length;i++){
   const {spans,fps}=StudioEditor.draftLayout(draft);
   const next=spans[i],prev=spans[i-1],src=grid.sources[i-1];
   if(!next)continue;
   const extra=Math.round((grid.starts[i]-next.at-next.overlap/2)*fps);
   if(!extra&&!next.overlap)continue;
   const clip=prev.item;
   if(next.item.id!==grid.sources[i].id||clip.id!==src.id||clip.trim!==src.trim||
      clip.speed!==src.speed||Math.abs(clip.seconds-grid.lengths[i-1])>.001){
    notes.push('Check the beat after trimming clip '+i+'.');continue
   }
   const length=Math.round((prev.length+extra/fps)*1000)/1000;
   if(length<.1||length>1800||length>src.seconds+.001&&!/\.(png|jpe?g|webp)$/i.test(clip.name)){
    notes.push('Clip '+i+' has no spare frames for this overlap.');continue
   }
   clip.seconds=length;
   const end=StudioEditor.draftLayout(draft).spans[i];
   notes.push('Shot '+(i+1)+(end.overlap?' transition center · ':' cut · ')+(end.at+end.overlap/2).toFixed(2)+'s');
  }
  if(StudioEditor.draftLayout(draft).duration>1800)throw Error('The edit would exceed 30 minutes.');
  return notes.join(' / ');
 }
 async function build(actions,before,job){
  validate(actions);
  if(actions.at(-1)?.type==='director'){
   verify(window.StudioDirector,'Director is unavailable.');
   verify(actions.at(-1).source==='new'||before.director?.song,'Choose an existing track in Music Video Director first, then request this plan again.');
   return {director:actions,edits:{},rows:actions.map(({type,...fields})=>({
    name:type==='music'?'Original soundtrack':type==='director'?'Music Video Director':'Scene '+fields.index,fields
   }))}
  }
  if(actions.at(-1)?.type==='sequence')return planSequence(actions,before);
  const edits={},rows=[];
  let open,render,project,last,grid,globalTransition;
  const transitions=new Map();
  for(const {type,...p} of actions){
   if(job?.stop)throw Error('Request stopped. Your timeline is unchanged.');
   let name=label(type);
   switch(type){
    case 'open': open=p.target;name='Open '+label(open);break;
    case 'render': render=p.target;name='Request '+label(render)+' render';break;
    case 'theme': edits.theme=p.mode;name='Appearance';break;
    case 'project': project=p.name.trim();name='Save as a new project';break;
    case 'video':
     last='video';Object.assign(edits.video??=clone(before.video),p);break;
    case 'image':
     verify(before.image.operation==='generate','Your image draft is in editing mode. Switch Image to generation first to preserve it.');
     last='image';Object.assign(edits.image??=clone(before.image),p);break;
    case 'music':case 'mesh':
     last=type;Object.assign(edits[type]??={},p);break;
    case 'narrate':{
     verify(systemSpeech(before.narrate),'Select Text to speech in Audio and turn off saved voice references first. Your recording and voice settings are unchanged.');
     name='System narration';last='narrate';
     const n=edits.narrate??=clone(before.narrate);
     if(p.script!==undefined)n.prompt=p.script;
     if(p.speed!==undefined)n.speed=p.speed;
     if(p.speakerIndex!==undefined){
      n.speaker=p.speakerIndex===0?'':voices()[p.speakerIndex];
      verify(n.speaker!==undefined,'Open Audio and choose an available system voice first.');
      p.voice=n.speaker||'System default';
     }
     break;
    }
    default:{
     last='editor';
     const s=edits.editor??=clone(before.editor);
     if(type==='timeline'){
      name='Timeline settings';
      Object.assign(s,p);
      if(p.transition)globalTransition=p.transition;
      if(grid&&p.transition){
       for(let i=1;i<grid.starts.length;i++){
        const c=s.assets.visuals[i];
        if(c?.id===grid.sources[i].id&&!transitions.has(i))c.transition='inherit';
       }
      }
      if(p.fps||p.ratio||p.export)s.preset='custom';
      if(p.fps&&!p.interpolate)s.interpolate=false;
     }else if(['beat_sync','motion','smart_audio','trim_silence'].includes(type)){
      const title={beat_sync:'Beat sync',motion:'Motion keyframes',smart_audio:'Smart audio',trim_silence:'Trim silence'}[type];
      const audio=type==='beat_sync'||type==='smart_audio'||p.track==='sound';
      name=title+' · '+(audio?'Audio ':'Video ')+p.index;
      if(job)sequenceStatus('Preparing '+title.toLowerCase()+'…');
      const sources=type==='beat_sync'?clone(s.assets.visuals):null;
      const summary=await TimelineAudio.edit(s,{type,...p});
      if(sources){
       // Capture hard-cut beats before restoring explicit transitions from this plan.
       grid={sources,fields:p,starts:StudioEditor.draftLayout(s).spans.map(span=>span.at),lengths:s.assets.visuals.map(c=>c.seconds)};
       s.assets.visuals.forEach((c,i)=>{
        if(!i)return;
        const request=transitions.get(i);
        if(request&&request.id===c.id)c.transition=request.transition;
        else if(globalTransition)c.transition='inherit';
       });
      }
      p.result=summary;
     }else if(type==='caption'){
      verify(s.captions.length<2000,'Your caption track is full.');
      name='Add caption';
      const cue={style:'subtitle',animation:'none',at:0,seconds:3,...p};
      Object.assign(p,cue);
      if(p.font){
       const list=await refreshFonts(),normalized=p.font.trim().toLowerCase();
       const match=list.find(f=>f.name.toLowerCase()===normalized);
       verify(match,'The font “'+p.font+'” is unavailable. Import it first or choose a different family.');
       cue.font=match.key;p.font=match.name;
      }
      s.captions.push(cue);
     }else{
      const {track,index,...changes}=p;
      const c=s.assets[track][index-1];
      verify(c,'There is no '+(track==='sound'?'audio':'visual')+' clip '+index+'. Check the timeline and try again.');
      verify(!/\.(png|jpe?g|webp)$/i.test(c.name)||!['speed','volume','muted','trim'].some(k=>k in changes),'Still images have no sound or playback speed.');
      if(p.speed)c.seconds=Math.min(1800,Math.max(.1,Math.round(c.seconds*(c.speed||1)/p.speed*1000)/1000));
      if(track==='visuals'&&changes.transition)transitions.set(index-1,{id:c.id,transition:changes.transition});
      Object.assign(c,changes);name=(track==='sound'?'Audio':'Visual')+' clip '+index;
     }
    }
   }
   rows.push({name,fields:p});
  }
  if(grid){
   const note=alignTransitions(edits.editor,grid);
   if(note)grid.fields.timing=note;
  }
  if(edits.mesh){
   const m=edits.mesh,method=m.method||before.mesh.method||'silhouette',built=method==='silhouette';
   verify(!m.layout||built||method==='hunyuan','This model only accepts a single image. Omit the sheet layout.');
   verify(m.texture===undefined||built,'Only the built-in method can bake a texture.');
   verify(!(m.finish||m.rig||m.motion)||built||method.startsWith('tripo'),'Use built-in or Tripo for surface finishes, rigs and animation.');
   verify(m.seed===undefined||(!built&&method!=='triposr'),'This method has no seed setting.');
  }
  if(edits.music){
   // Assistant lyrics start in Text. Explicit arrangements always remain protected.
   verify(before.music.musicOperation!=='remix','Switch Music Studio to a generation session before changing song settings.');
   if(edits.music.lyrics!==undefined){
    const parts=before.music.sections||[];
    const pristine=parts.length===2&&parts[0].type==='Verse'&&parts[1].type==='Chorus'&&
     parts.every(p=>!p.lyrics&&!p.direction&&p.repeat===1&&p.vocalStyle==='auto'&&p.delivery==='auto');
    verify(before.music.musicMode!=='advanced'||pristine,'Your lyrics are arranged in sections. Switch Lyrics to Text to change the lyrics with Assistant.');
    edits.music.musicMode='simple'
   }
  }
  const v=edits.video;
  if(v){
   const h=v.model==='h3',d=+v.duration;
   const valid=(d>=(h?4:1)&&d<=(h?10:8))||(d>=10&&d%5===0);
   if(!valid&&v.model!==before.video.model&&typeof v.duration==='string'){
    v.duration=h?5:3;rows.push({name:'Compatible duration',fields:{duration:v.duration}})
   }else verify(valid,'This duration is unavailable for '+labels[v.model]+'. Try 5 seconds or a multiple of 5 for linked shots.');
   if(!h)verify(!actions.some(a=>a.type==='video'&&a.audio),'Generated audio requires MiniMax H3.');
   if(v.model!==before.video.model)rows.push({name:'Switch model',fields:{sampler:'Use compatible settings for '+labels[v.model]}});
  }
  return {edits,open,render,project,last,rows};
 }
 function writeDrafts(edits){
  if(edits.editor)StudioEditor.applyDraft(edits.editor);
  if(edits.image)StudioCreative.load(edits.image);
  if(edits.narrate)StudioCreative.load(edits.narrate);
  for(const k of ['music','mesh'])if(edits[k]){
   for(const [field,value] of Object.entries(edits[k]))drafts[k][field].value=String(value);
   if(k==='mesh')toolPanels.mesh.syncMethod(drafts.mesh.method.value)
  }
  if(edits.video){
   const v=edits.video;
   if(model()!==v.model){$('model').value=v.model;changeModel()}
   VideoTuning.load(v.tuning);
   for(const id of ['duration','prompt','negative','quality','seed','steps','shots'])$(id).value=v[id];
   ratio=v.ratio;$('audio').checked=v.audio;$('exportSize').value=v.export;
  }
  if(edits.theme)setTheme(edits.theme,true);
  controls();draftChanged()
 }
 function go(target){
  if(tools.includes(target))return switchTool(target);
  switch(target){
   case 'library':return openView('library');
   case 'models':return StudioModels.open();
   case 'keys':return StudioCloud.settings(provider);
   case 'connectors':return window.openConnectors();
   case 'projects':return $('projects').click();
   case 'queue':return $('queue').click();
   case 'storyboard':return $('board').click();
   case 'director':return window.StudioDirector.open();
   case 'characters':return $('cast').click();
   case 'status':return $('system').click();
  }
 }
 function ready(){
  verify(!sending&&!restoring&&!StudioEditor.isImporting()&&!$('creative-operation')?.disabled&&!document.querySelector('dialog[open]'),
   'Finish importing, recording or working in the open dialog first.');
 }
 const get=k=>$('as-'+k);
 const pane=el('aside','glass');pane.id='studioAssistant';pane.hidden=true;
 pane.setAttribute('aria-label','Studio assistant');
 const plus='<i><svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></i>';
 const ic=k=>'<i>'+icon(k)+'</i>';

 pane.innerHTML=`
  <div class="as-head">
   <h2>${ic('stars')}Assistant</h2>
   <button id="as-new" title="New chat" aria-label="New chat">${plus}</button>
   <button id="as-history" title="Chat history" aria-label="Chat history" aria-controls="as-sessions" aria-expanded="false">${ic('clock')}</button>
   <button id="as-close" title="Close assistant (Esc)" aria-label="Close assistant">${ic('x')}</button>
  </div>
  <div id="as-sessions" hidden></div>
  <div id="as-log" role="log" aria-label="Messages" aria-live="polite" tabindex="0"></div>
  <div id="as-busy" role="status" hidden><span></span><button id="as-stop">Stop</button></div>
  <div id="as-composer">
   <div class="as-settings">
    <button id="as-context" aria-expanded="false" aria-controls="as-inspect"></button>
    <button id="as-connectors" title="Runway &amp; Higgsfield">Connectors</button>
    <button id="as-settings" title="Model settings" aria-label="Model settings">${ic('gear')}</button>
   </div>
   <div id="as-inspect" hidden>
    <label><input type="checkbox" id="as-share">Include workspace details</label>
    <p>Tool, current video, image or music prompt, model availability, tool settings and timeline counts. No lyrics, narration scripts, file names or media.</p>
    <pre id="as-context-data"></pre>
   </div>
   <textarea id="as-input" rows="2" maxlength="4000" aria-label="Message the assistant" placeholder="Ask a question or describe an edit…"></textarea>
   <div class="as-actions">
    <div class="as-picker"><select id="as-model" aria-label="Assistant model"></select>${ic('down')}</div>
    <button id="as-think" aria-pressed="false" title="Use more time and memory for reasoning" hidden>Think</button>
    <button id="as-send" aria-label="Send message" title="Send (Enter)">${ic('arrow')}</button>
   </div>
  </div>
  <div class="as-note" id="as-note"></div>`;
 document.body.append(pane);
 const launcher=$('assistantToggle'),input=get('input'),picker=get('model'),log=get('log');
 const box=(cls,...children)=>{const n=el('div',cls);n.append(...children);return n};
 const action=(text,fn,cls='as-soft')=>button(text,fn,cls);
 let locals=[],provider='local',selected='',history=[],thread,busy=null,proposed=null,savedFocus;
 let loadError='',loadId=0,thinking=false,priorContext='';
 const available=()=>locals.find(m=>m.id===selected);
 const name=()=>provider==='local'?available()?.name||'Local':selected;
 const key=()=>provider+'/'+selected;
 const chatName=c=>c.messages.find(m=>m.role==='user')?.content.slice(0,70)||'New conversation';
 const bottom=()=>{log.scrollTop=log.scrollHeight};
 function card(cls,...nodes){
  const n=box(cls,...nodes);thread.body.append(n);bottom();return n
 }
 function info(text,error=false){return card(error?'as-error':'as-info',text)}
 function bubble(role,text,source){
  const head=box('as-source',role==='assistant'?glyph('stars'):glyph('create'),el('strong','',source));
  const body=el('div','as-message',text);
  if(role==='assistant'){
   const copy=action('',async()=>{
    try{await navigator.clipboard.writeText(text);notice('Copied reply.')}
    catch{notice('Select the reply to copy it.')}
   },'as-icon');
   copy.setAttribute('aria-label','Copy response');copy.title='Copy response';copy.append(glyph('copy'));head.append(copy);
  }
  return card('as-turn as-'+role,head,body)
 }
 function welcome(){
  if(!thread||thread.messages.length)return;
  refreshFonts().catch(()=>{});
  const hero=box('as-welcome',box('as-halo',glyph('stars')),el('h3','','What are we making?'),
    el('p','','Ask for a first draft, a timeline edit or help with a tool. Review every change before it runs.'));
  for(const [symbol,title,text] of [
   ['film','Set up a cinematic shot','Draft a five-second landscape video of a lone sailboat crossing a misty lake at dawn. Use a slow camera push.'],
   ['music','Direct a music video','Prepare an original 20-second instrumental soundtrack and a four-scene Director plan for a night courier racing the sunrise. Give each scene a different camera move.'],
   ['timeline','Edit to the beat','On my timeline, sync the cuts to the first audio layer every four beats. Lower the music under dialogue, push in on the first shot and add a title with a stamp animation.'],
   ['sliders','Help me choose a model','Which installed models could I use for my next video? Explain the differences.']
  ]){
   const b=action('',()=>{input.value=text;resize();input.focus()},'as-suggestion');
   b.append(glyph(symbol),el('span','',title),glyph('arrow'));hero.append(b)
  }
  thread.body.replaceChildren(hero)
 }
 function toggleHistory(show){
  const list=get('sessions');
  get('history').setAttribute('aria-expanded',String(show));list.hidden=!show;
  if(!show)return;
  list.replaceChildren(el('h3','','This session'));
  for(const c of history.filter(c=>c.messages.length)){
   const b=action('',()=>activate(c),'as-thread');
   b.append(el('span','',chatName(c)),el('small','',c.name));b.disabled=!!busy;
   const remove=action('',()=>{
    if(c===thread)activate();
    history=history.filter(x=>x!==c);toggleHistory(true)
   },'as-icon');remove.title='Delete chat';remove.setAttribute('aria-label','Delete chat '+chatName(c));remove.disabled=!!busy;
   remove.append(glyph('x'));list.append(box('as-chat',b,remove));
  }
  if(list.childElementCount===1)list.append(el('p','','No messages yet.'));
  list.append(el('p','','Chats stay in this window until you close it.'))
 }
 function discard(){
  if(!proposed)return;
  proposed.node.replaceWith(el('p','as-info','Proposal dismissed.'));
  proposed=null
 }
 function activate(next){
  if(busy)return;
  discard();toggleHistory(false);
  if(thread){thread.draft=input.value;thread.share=get('share').checked}
  const draft=!next&&thread&&!thread.messages.length?input.value:'';
  if(next){
   provider=next.provider;selected=next.selected;
   picker.value=key();
  }
  thread=next||{name:name(),provider,selected,messages:[],share:provider==='local',draft,body:box('as-thread-body')};
  history=[thread,...history.filter(c=>c!==thread&&(c.messages.length||c.draft))].slice(0,20);
  get('share').checked=thread.share;
  get('inspect').hidden=true;get('context').setAttribute('aria-expanded','false');
  input.value=thread.draft;log.replaceChildren(thread.body);welcome();update();resize();bottom();
  if(!pane.hidden)input.focus()
 }
 function switchModel(){
  if(busy)return;
  const draft=input.value;
  [provider,selected]=picker.value.split('/');
  // Never carry a local conversation to a cloud provider.
  const existing=history.find(c=>c.provider===provider&&c.selected===selected);
  activate(existing);if(!input.value){input.value=draft;resize()}
 }
 function updateContext(){
  const here=view==='library'?'Library':label(tool),share=get('share').checked;
  const marker=[here,share,provider].join('/');
  if(marker!==priorContext){
   priorContext=marker;
   get('context').replaceChildren(glyph(view==='library'?'grid':notes[tool][2]),
    el('span','',share?here+' context':'Context off'),glyph('down'))
  }
  if(!get('inspect').hidden)get('context-data').textContent=JSON.stringify(context(capture()),null,2)
 }
 function update(){
  const local=provider==='local',installed=available()?.installed;
  picker.disabled=get('new').disabled=get('history').disabled=get('share').disabled=!!busy;
  get('think').hidden=!local||!available()?.reasoning;
  get('think').setAttribute('aria-pressed',String(thinking));
  get('think').disabled=!!busy;
  get('settings').title=local?'Model settings':'Cloud API keys';
  get('settings').setAttribute('aria-label',get('settings').title);
  get('busy').hidden=!busy;
  const n=get('note');n.replaceChildren();
  if(local&&loadError)n.append(loadError,' ',action('Retry',loadModels,''));
  else if(local&&!installed)n.append(available()?.note||'Choose a local model to get started.',' ',action('Models',()=>go('models'),''));
  else if(local)n.append('Runs on this device',el('span','','·'),'Shift + Enter for a new line');
  else n.append('Review before sending to '+providers[provider]+'. Charges may apply.');
  get('send').disabled=!!busy||!input.value.trim();
  get('send').title=local&&!installed?'Choose a local model':local?'Send (Enter)':'Review cloud request';
  updateContext()
 }
 function resize(){
  input.style.height='auto';input.style.height=input.scrollHeight+'px';
  get('send').disabled=!!busy||!input.value.trim()
 }
 async function loadModels(){
  const epoch=++loadId;
  let next=[];
  try{
   const result=await api('assistant',{action:'models'});
   if(epoch!==loadId||busy)return;
   next=result.models;verify(Array.isArray(next),'No local model list.');loadError='';
  }catch{if(epoch!==loadId||busy)return;loadError='Local model list unavailable.';next=[]}
  locals=next;
  const group=(title,values)=>{
   const g=el('optgroup');g.label=title;
   for(const [name,id,hint] of values){const o=new Option(name,id);o.title=hint||name;g.append(o)}
   return g
  };
  picker.replaceChildren(group('On this device',locals.length?
   locals.map(m=>[m.name+(m.installed?'':' · Install'),'local/'+m.id,m.note||m.description]):[['Local models','local/']]));
  for(const [p,models] of Object.entries(cloudModels)){
   const choices=[...new Set([...models,...history.filter(c=>c.provider===p).map(c=>c.selected)])];
   picker.append(group(providers[p]+' API',choices.map(m=>[providers[p]+' · '+m,p+'/'+m])))
  }
  if(provider==='local'&&!available())selected=(locals.find(m=>m.installed&&m.id==='qwen8gguf')||locals.find(m=>m.installed)||locals[0])?.id||'';
  picker.value=key();
  if(!thread||thread.selected!==selected)activate();else update()
 }
 function setBusy(job,msg=''){
  busy=job;get('busy').firstElementChild.textContent=msg;
  get('stop').hidden=!!job?.applying;get('stop').disabled=false;update()
 }
 function review(title,summary,detail,ok){
  return new Promise(resolve=>{
   const d=el('dialog','as-confirm');
   d.setAttribute('aria-labelledby','as-confirm-title');
   const h=el('h2','',title);h.id='as-confirm-title';
   const yes=action(ok,()=>d.close('send'),'as-primary');
   yes.id='as-confirm';
   const no=action('Cancel',()=>d.close());no.autofocus=true;
   d.append(h,el('p','',summary),el('pre','',detail),box('as-row',no,yes));
   d.onclose=()=>{d.remove();resolve(d.returnValue==='send')};
   document.body.append(d);d.showModal()
  })
 }


 // A sequence has one trusted media handoff. A model can request "last" but it
 // cannot supply a file, URL or job ID, or choose some other Library result.
 const sameDraft=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const sameProject=(job,s)=>(job.project||'')===(s.project||'');
 const emptyTimeline=t=>!t.assets.visuals.length&&!t.assets.sound.length&&!t.captions.length;
 function previousSource(s){
  const saved=thread?.generated;
  if(!saved||saved.project!==s.project)return null;
  if(!emptyTimeline(s.editor)&&!sameDraft(saved.editor,s.editor))return null;
  const j=state.jobs.find(j=>j.id===saved.id);
  return j?.status==='done'&&sameProject(j,s)&&['wan','h3'].includes(j.settings.model)&&fileExt(j)==='mp4'?j:null
 }
 function sourceLength(j){
  const length=j.media?.duration||j.settings.frames/24||j.settings.duration;
  verify(range(.1,320)(length),'The source duration is unavailable. Check the video in Library.');
  return Math.round(length*1000)/1000
 }
 async function editSequence(seq,before,source){
  let editor;
  if(seq.continueDraft){
   editor=clone(before.editor);
   verify(editor.assets.visuals.length===1&&editor.assets.visuals[0].id==='job.'+source.id);
  }else{
   const clip={seconds:source?sourceLength(source):seq.video.duration,speed:1,
    id:source?'job.'+source.id:'',name:source?.file||'Generated clip.mp4'};
   editor={model:'editor',prompt:'Edited · '+seq.prompt.slice(0,80),preset:'custom',export:'hd',fit:'fit',
    ratio:(source?.settings||seq.video).ratio,fps:24,transition:'cut',overlap:.5,muted:false,masterVolume:100,
    assets:{visuals:[clip],sound:[]},captions:[]};
  }
  const edit=await build(seq.steps,{...before,editor});
  const draft=edit.edits.editor||editor;
  const fps=draft.interpolate?60:draft.fps,seconds=draft.assets.visuals[0].seconds;
  const duration=Math.max(1,Math.round(seconds*fps))/fps;
  verify(draft.captions.every(c=>c.at<duration),'A caption starts after the edited clip ends. Ask for an earlier caption or a longer clip.');
  return {draft,rows:edit.rows}
 }
 async function planSequence(actions,before){
  const fresh=actions.at(-1).source==='new',prior=fresh?null:previousSource(before);
  if(fresh)verify(emptyTimeline(before.editor),'Your timeline contains work. Save it and start with an empty timeline before generating a new cut.');
  else verify(prior,'There is no reusable clip from this chat in the current project, or the timeline changed. Your edits are safe.');
  const steps=actions.filter(a=>['timeline','clip','caption','motion'].includes(a.type));
  const seq={steps,sourceId:prior?.id,continueDraft:!emptyTimeline(before.editor)};
  const rows=[];
  if(fresh){
   const raw=actions.find(a=>a.type==='video');
   const v=(await build([raw],before)).edits.video;
   const video=seq.video={model:v.model,prompt:raw.prompt,ratio:v.ratio,duration:+v.duration,
    quality:v.quality,steps:+v.steps,export:raw.export||'original',extend:+v.duration>(v.model==='h3'?10:8),
    audio:v.model==='h3'&&v.audio};
   verify(rules.video.steps(video.steps),'Choose 8–80 video steps before sending this request.');
   if(raw.seed!==undefined)video.seed=raw.seed;
   if(raw.negative&&video.model==='wan')video.negative=raw.negative;
   seq.prompt=video.prompt;
   rows.push({name:'Generate a new clip',fields:{...video,model:labels[v.model],seed:video.seed??'Random'}})
  }else{
   seq.prompt=prior.settings.prompt;
   rows.push({name:'Use the original clip from Library',fields:{file:prior.file,duration:sourceLength(prior)}})
  }
  const {draft,rows:changes}=await editSequence(seq,before,prior);
  rows.push({name:seq.continueDraft?'Continue your previous cut':'Import into the empty timeline',fields:{}},...changes,
   {name:'Export a separate MP4',fields:{ratio:draft.ratio,export:draft.export,fps:draft.interpolate?60:draft.fps}});
  return {edits:{},rows,seq}
 }
 const sequenceStatus=text=>get('busy').firstElementChild.textContent=text;
 const continueRun=run=>verify(!run.stop,'Sequence stopped. Completed videos stay in Library.');
 function checkWorkspace(run,before){
  continueRun(run);ready();
  verify(window.projectId===before.project&&sameDraft(StudioEditor.save(),before.editor),
   'The project or timeline changed. Your edits were kept and no new job was submitted.')
 }
 function checkQueue(snapshot,seq){
  verify(snapshot.ready&&!snapshot.installing&&!snapshot.error,'Wait for the local engine and model setup to finish.');
  verify(snapshot.available.editor,'Timeline export needs the local editing tools.');
  if(seq.video)verify(snapshot.available[seq.video.model],'Install '+labels[seq.video.model]+' in Models first.');
  verify(!snapshot.paused,'Resume the render queue first.')
 }
 async function submitStage(run,payload,title,previous){
  continueRun(run);sequenceStatus(title+' · Adding to queue…');
  const {id}=await api('render',payload);
  verify(typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)&&!previous.some(j=>j.id===id),
   'Could not identify the new job. Check the render queue before retrying.');
  run.id=id;
  try{
   for(;;){
    if(run.stop)await cancel(run);
    continueRun(run);
    const snapshot=await api('state'),job=snapshot.jobs.find(j=>j.id===id);
    continueRun(run);
    verify(job&&job.settings.model===payload.model&&sameProject(job,payload),'The expected render is missing. Check the queue.');
    if(job.status==='done'){
     verify(fileExt(job)==='mp4','The render did not return a video.');
     return job
    }
    verify(live(job),title+' · '+(job.message||job.status));
    const progress=job.status==='rendering'?Math.round(job.progress||0)+'%':job.status;
    sequenceStatus(title+' · '+(snapshot.paused?'Paused in Queue':progress));
    await new Promise(resolve=>setTimeout(resolve,1200))
   }
  }finally{run.id=null}
 }
 async function runSequence(seq,rows,before){
  const fresh=!!seq.video;
  const detail=rows.map(({name,fields})=>[name,...Object.entries(fields).filter(([k])=>!['track','index'].includes(k))
   .map(([k,v])=>pretty(k)+'  '+formatField(k,v))].join('\n')).join('\n\n');
  const summary=fresh?'Run two local jobs. Generate a text-only clip, import it, apply these edits and export a new MP4. Your Video draft stays unchanged.':
   'Reuse the original clip in this project, apply these edits and queue one local MP4 export.';
  if(!await review(fresh?'Generate, edit and export?':'Edit and export again?',
    summary+' Keep Video Gen open. These jobs can use significant GPU time and disk space.',detail,
    fresh?'Run both jobs':'Edit and export'))return info('Sequence dismissed. No jobs were queued.');
  verify(unchanged(before),'The workspace changed. Review a fresh plan first.');
  const run={sequence:true};
  setBusy(run,'Checking local tools…');
  const snapshot=await api('state');checkQueue(snapshot,seq);checkWorkspace(run,before);
  const project=before.project||'';
  let source;
  if(fresh){
   source=await submitStage(run,{...seq.video,project},'1 / 2 · Generate',snapshot.jobs);
   thread.generated={id:source.id,project:before.project};
   info('Source saved to Library · '+source.file);
   await refresh()
  }else{
   source=snapshot.jobs.find(j=>j.id===seq.sourceId);
   verify(source?.status==='done'&&source.id===previousSource(before)?.id&&sameProject(source,before)&&fileExt(source)==='mp4',
    'The original Library clip is unavailable.');
  }
  checkWorkspace(run,before);
  const {draft}=await editSequence(seq,before,source);
  checkWorkspace(run,before);
  StudioEditor.applyDraft(draft);go('editor');draftChanged();
  const mounted=StudioEditor.save();
  thread.generated.editor=mounted;
  verify(mounted.assets.visuals[0]?.id==='job.'+source.id,'The timeline did not receive the generated clip.');
  const result=await submitStage(run,{...mounted,project},fresh?'2 / 2 · Export':'Export',[source,...snapshot.jobs]);
  verify(result.settings.assets?.visuals?.[0]?.id==='job.'+source.id,'Check the exported source in Library.');
  await refresh();
  const show=action('View MP4',()=>{
   try{
    ready();
    verify(state.jobs.some(j=>j.id===result.id&&j.status==='done'),'This export is missing from Library.');
    switchTool('editor');choose(result.id)
   }catch(e){info(e.message,true)}
  });
  const done=card('as-sequence-done',box('as-outcome',glyph('check'),'Export saved to Library',show),el('small','',result.file));
  done.dataset.sourceId=source.id;done.dataset.exportId=result.id;
 }
 // A proposal is valid for the precise drafts it was made against. The text
 // sent to the model is a separate, small, opt-in subset of that workspace.
 const pretty=k=>k.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase());
 const formatField=(k,x)=>k==='keyframes'?x.map(pt=>pt.at+'% · '+pt.zoom+'% zoom at '+pt.x+', '+pt.y).join(' / '):typeof x==='boolean'?x?'On':'Off':x===''?'Clear':String(x);
 async function showPlan(actions,before,job){
  const plan=await build(actions,before,job);
  verify(!job.stop,'Request stopped. Your timeline is unchanged.');
  verify(unchanged(before),'The workspace changed. Your latest edits are safe. Ask again to review an updated plan.');
  const node=card('as-plan',box('as-plan-head',glyph('sliders'),el('strong','','Review changes'),
   el('small','',actions.length+(actions.length===1?' step':' steps'))));
  for(const {name,fields} of plan.rows){
   const step=box('as-step',el('strong','',name));
   for(const [k,x] of Object.entries(fields)){
    if(['track','index','target'].includes(k))continue;
    const value=formatField(k,x);
    step.append(box('as-field',el('span','',pretty(k)),el('span','',value)))
   }
   node.append(step)
  }
  const warnings=[];
  if(actions.some(a=>a.type==='beat_sync'))warnings.push('Beat sync uses hard cuts except where this plan specifies transitions.');
  if(actions.some(a=>a.type==='trim_silence'))warnings.push('Video trims move captions. Other audio stays in place.');
  if(plan.project)warnings.push('Saves this workspace under the new name and turns on autosave.');
  if(Object.keys(plan.edits).some(k=>k!=='theme'))warnings.push('Replaces only the listed draft settings.'+(before.project?' Your project autosaves.':''));
  if(plan.render)warnings.push('A second confirmation is required to queue the render.');
  if(plan.director)warnings.push('Opens an editable storyboard. Review each shot in Director before approving any renders.');
  if(plan.seq)warnings.push('Review the complete sequence before starting. Keep this window open until export finishes.'+(before.project?' Timeline changes autosave.':''));
  if(warnings.length)node.append(el('p','',warnings.join(' ')));
  const apply=action(plan.seq?'Review sequence':'Apply plan',async()=>{
   if(busy||proposed?.node!==node)return;
   try{ready()}catch(e){info(e.message,true);return}
   if(!unchanged(before)){
    discard();info('Your workspace changed. Kept your edits. Send the request again to make a new plan.',true);return
   }
   proposed=null;buttons.remove();setBusy({applying:true},'Applying changes…');
   const changed=Object.keys(plan.edits);
   let applied=false;
   try{
    if(plan.seq)return await runSequence(plan.seq,plan.rows,before);
    if(plan.director){
     const opened=await window.StudioDirector.fromAssistant(plan.director);
     info(opened?'Storyboard ready in Director. Review it before rendering.':'Kept the previous storyboard.');
     return
    }
    if(plan.project){
     // Save the old draft before splitting off a new, autosaved project.
     await saveBeforeClose();verify(unchanged(before),'The workspace changed while saving. Try again.');
     await saveProject('create',plan.project);
     info('Created project “'+plan.project+'”.');
     verify(unchanged({...before,project:window.projectId}),'The workspace changed. Kept your edits in the new project.')
    }
    if(changed.length){
     const prior=Object.fromEntries(changed.map(k=>[k,before[k]]));
     for(const k of ['music','mesh'])if(plan.edits[k]){
      // Create a previously unopened panel only after approval. Never write attachments.
      if(!toolPanels[k])buildPanel(k);
      prior[k]=Object.fromEntries(Object.keys(plan.edits[k]).map(field=>[field,drafts[k][field].value]));
     }
     writeDrafts(plan.edits);applied=true;
     const after=capture();
     const undo=action('Undo changes',()=>{
      if(busy)return;
      if(!unchanged(after)){undo.disabled=true;return info('Your drafts have changed since this plan. Your newer edits are safe.')}
      try{ready();writeDrafts(prior);undo.disabled=true;info('Restored the previous settings.')}
      catch(e){info(e.message,true)}
     });
     const item=card('as-outcome',glyph('check'),'Applied to workspace',undo);
     // A previous chat cannot retain media or undo actions indefinitely.
     thread.releaseUndo?.();thread.releaseUndo=()=>{undo.onclick=null;undo.remove();item.classList.add('as-past')};
    }
    if(plan.last&&!plan.open&&!plan.render)go(plan.last);
    if(plan.render)await queue(plan.render);
    if(plan.open){go(plan.open);info('Opened '+label(plan.open)+'.')}
   }catch(e){info((applied?'Draft changes applied. ':'')+e.message,true)}
   finally{setBusy(null);bottom()}
  },'as-primary');
  apply.id='as-apply';
  const buttons=box('as-row',action('Dismiss',discard),apply);
  node.append(buttons);
  proposed={node};
  node.scrollIntoView({block:'nearest'})
 }
 async function queue(target){
  if(target==='image')verify(StudioCreative.save('image').operation==='generate','Switch Image to generation mode before queuing a picture.');
  if(target==='narrate')verify(systemSpeech(StudioCreative.save('narrate')),'Switch Audio to text to speech without a saved reference before queuing narration.');
  go(target);
  if($('go').dataset.setup==='true'||$('go').disabled){
   info('Nothing queued. '+($('warning').hidden?'Check the inputs and required models for '+label(target)+'.':$('warning').textContent),true);return
  }
  const s=capture();
  if(target==='mesh')verify(s.picture,'Choose a model sheet or cutout in 3D model before rendering.');
  const m=s.music,mix=m.musicOperation==='remix',takes=target==='music'&&!mix?(+m.takes||1):1;
  if(target==='music'&&s.singer)verify(s.singerApproved,'Confirm permission for the selected singer in Music Studio before rendering.');
  const detail=target==='video'?[labels[s.video.model],s.video.prompt,s.frame||s.reuse?'Includes the selected start frame.':'',s.video.shots]:
   target==='image'?[s.image.checkpoint,s.image.prompt]:
   target==='music'?[mix?'Mix a recording':[
     drafts.music.musicModel?.selectedOptions[0]?.textContent||'ACE-Step',m.musicOperation||'generate',m.duration+' s',m.bpm+' BPM',takes+' take'+(takes===1?'':'s')].join(' · '),
    m.prompt,mix?'':m.musicMode==='advanced'?(m.sections?.length?JSON.stringify(m.sections,null,2):'Instrumental'):m.lyrics||'Instrumental',
    [m.vocalStyle,m.delivery,m.separator,m.stem,m.format].filter(Boolean).join(' · '),
    s.guide?'Source recording · '+s.guide.name:'',s.backing?'Backing · '+s.backing.name:'',
    s.singer?'Singer · '+s.singer.name+' · Only proceed with permission to use this voice.':'']:
   target==='mesh'?[drafts.mesh.method.selectedOptions[0].textContent,s.mesh.detail+' detail · Uses the chosen picture.',$('warning').textContent]:
   target==='narrate'?[s.narrate.speaker||'System default voice',s.narrate.speed+'% rate',s.narrate.prompt]:
   [s.editor.prompt,s.editor.assets.visuals.length+' visuals · '+s.editor.assets.sound.length+' audio clips · '+s.editor.captions.length+' captions'];
  verify(['editor','mesh'].includes(target)||s[target].prompt.trim(),'Add a prompt or script before rendering.');
  if(!await review('Queue '+label(target)+'?', 'This starts '+(takes===1?'a local job':takes+' local jobs')+' using the current settings. Rendering can use significant GPU time and disk space.',
   [$('info').textContent,...detail].filter(Boolean).join('\n\n'),'Queue render'))return info('Render skipped. Your drafts are still here.');
  ready();verify(unchanged(s)&&tool===target&&$('go').dataset.setup!=='true'&&!$('go').disabled,'Settings changed. Review the draft and queue it from the workspace.');
  if(await submit())info('Added to the render queue.');
  else info('Check the input settings and render queue.',true)
 }
 function recent(text){
  const list=[];let left=12000;
  for(const m of [...thread.messages,{role:'user',content:text}].reverse().slice(0,12)){
   const content=m.content.slice(0,4000);
   if(content.length>left)break;
   list.unshift({role:m.role,content});left-=content.length
  }
  while(list.length&&list[0].role==='assistant')list.shift();
  return list
 }
 async function cancel(job){
  if(!job.id||job.cancelling)return;
  job.cancelling=true;
  try{
   if(job.sequence)await api('cancel',{id:job.id});
   else await api('assistant',{action:'cancel',id:job.id})
  }
  catch{if(busy===job)info('Could not confirm cancellation. The request may still finish.',true)}
 }
 async function send(){
  const text=input.value.trim();
  if(!text||busy)return;
  const cloud=provider!=='local',bridge=window.pywebview?.api?.assistant;
  if(cloud&&window.VGOffline?.())return info('Offline mode is on. Choose a local model or change Studio settings.',true);
  if(cloud&&!bridge)return info('Use the desktop app to send a cloud request.',true);
  if(!cloud&&!available()?.installed)return go('models');
  if(get('share').checked){
   const activeThread=thread;
   await refreshFonts();
   if(busy||thread!==activeThread||text!==input.value.trim())return;
  }
  const before=capture(),messages=recent(text);
  const payload={action:'start',provider,model:selected,messages,context:get('share').checked?context(before):{}};
  if(cloud){
   const to=providers[provider];
   if(!await review('Send to '+to+'?',selected+' will receive the chat below and any selected context, along with the studio instructions. API charges and provider data policies apply.',
    JSON.stringify({messages,context:payload.context},null,2),'Send to '+to))return;
   payload.confirmed=true
  }else if(available().reasoning)payload.thinking=thinking;
  discard();
  if(!thread.messages.length)thread.body.replaceChildren();
  thread.messages.push({role:'user',content:text});bubble('user',text,'You');input.value='';resize();
  const job={};setBusy(job,cloud?'Waiting for '+providers[provider]+'…':'Starting local model…');
  input.focus();bottom();
  try{
   if(cloud&&window.VGOffline?.())throw Error('Offline mode is on. No cloud request was sent.');
   let r=cloud?await bridge(token,payload):await api('assistant',payload);
   while(r?.status==='running'&&!r.error){
    job.id=r.id||job.id;
    verify(job.id,'No request ID returned.');
    if(job.stop){await cancel(job);break}
    get('busy').firstElementChild.textContent=r.message||'Thinking…';
    await new Promise(resolve=>setTimeout(resolve,650));
    if(job.stop)break;
    r=await api('assistant',{action:'poll',id:job.id});
   }
   if(job.stop||r?.status==='cancelled')return info('Request stopped.'+(cloud?' Provider charges may still apply.':''));
   verify(r?.status==='done'&&!r.error,r?.error||r?.message||'Could not reach the assistant.');
   const reply=typeof r.text==='string'?r.text.trim():'';
   if(reply){thread.messages.push({role:'assistant',content:reply});bubble('assistant',reply,name()+(!cloud&&r.device?' · '+r.device:''))}
   if(r.actions?.length){job.id=null;await showPlan(r.actions,before,job)}
   else if(!reply)info('No reply was returned. Try a shorter request.',true)
  }catch(e){
   info(e.message||'Could not complete this request.',true);
   card('as-retry',action('Edit request',()=>{if(input.value.trim())return info('Finish your current message first.');input.value=text;resize();input.focus()}),
    cloud?action('API keys',()=>go('keys')):action('Models',()=>go('models')))
  }finally{
   setBusy(null);
   if(proposed)proposed.node.scrollIntoView({block:'nearest'});else bottom()
  }
 }
 get('stop').onclick=()=>{
  if(!busy||busy.applying)return;
  busy.stop=true;get('stop').disabled=true;get('busy').firstElementChild.textContent='Stopping…';cancel(busy)
 };
 function open(){
  if(!pane.hidden){input.focus();return}
  savedFocus=document.activeElement;pane.hidden=false;document.body.classList.add('as-open');
  launcher?.setAttribute('aria-expanded','true');
  if(!thread)activate();else{update();resize()}
  if(!busy)loadModels();
  input.focus({preventScroll:true});bottom()
 }
 function close(){
  pane.hidden=true;document.body.classList.remove('as-open');launcher?.setAttribute('aria-expanded','false');
  (savedFocus?.isConnected?savedFocus:launcher)?.focus({preventScroll:true})
 }
 const toggle=()=>pane.hidden?open():close();
 if(launcher)launcher.onclick=toggle;
 get('close').onclick=close;
 get('new').onclick=()=>{if(!busy){input.value='';activate()}};
 get('history').onclick=()=>toggleHistory(get('sessions').hidden);
 get('context').onclick=()=>{
  const n=get('inspect');n.hidden=!n.hidden;get('context').setAttribute('aria-expanded',String(!n.hidden));updateContext()
 };
 get('share').onchange=updateContext;
 window.addEventListener('studio-cloud-models',()=>{if(!busy&&!pane.hidden)loadModels()});
 get('settings').onclick=()=>go(provider==='local'?'models':'keys');
 get('think').onclick=()=>{thinking=!thinking;update()};
 get('connectors').onclick=()=>go('connectors');
 get('send').onclick=send;picker.onchange=switchModel;
 input.oninput=resize;
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!e.repeat){e.preventDefault();send()}};
 pane.addEventListener('paste',e=>e.stopPropagation());
 pane.addEventListener('drop',e=>{e.stopPropagation();if(e.dataTransfer.files.length)e.preventDefault()});
 document.addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]')||e.isComposing)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='j'){
   e.preventDefault();e.stopPropagation();if(!e.repeat)toggle()
  }
 },true);
 pane.addEventListener('keydown',e=>{
  e.stopPropagation();
  if(e.key==='Escape'){e.preventDefault();if(!get('sessions').hidden)toggleHistory(false);else close()}
 });
 document.addEventListener('close',e=>{if(!pane.hidden&&!busy&&e.target.id==='modelManager')loadModels()},true);
 setInterval(()=>{if(!pane.hidden)updateContext()},1000);
 window.openStudioAssistant=open;
 // Trash protects active sequences and sources used by follow-up requests.
 window.assistantMedia=()=>[busy?.sequence&&busy.id,...history.map(chat=>chat.generated?.id)];
})();
