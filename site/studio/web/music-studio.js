'use strict';
/* One local render per take. Section controls compile to ACE-Step performance tags. */
window.StudioMusic=(()=>{
 const kinds=['Intro','Verse','Pre-Chorus','Chorus','Hook','Bridge','Break','Solo','Outro'];
 const voices={auto:'Auto',female:'Female',male:'Male',duet:'Duet',choir:'Choir',instrumental:'Instrumental'};
 const delivery={auto:'Auto',soft:'Breathy',powerful:'Powerful',rap:'Rap',spoken:'Spoken word',melodic:'Melodic',gritty:'Raspy'};
 const models={music:'1.5 Turbo',music_base:'1.5 Base',music_xl:'XL Turbo',music_xl_sft:'XL SFT',music_xl_base:'XL Base'};
 const make=(type='Verse',lyrics='')=>({type,lyrics,repeat:1,vocalStyle:'auto',delivery:'auto',direction:''});
 const pair=(...children)=>{const box=el('div','two');box.append(...children);return box};
 const tip=text=>el('p','tip',text);
 const buttonText=(name,fn)=>button(name,fn,'msButton');
 const inputEvent=node=>node.dispatchEvent(new Event('input',{bubbles:true}));
 let view;

 function parseLyrics(text){
  const lines=text.replace(/\r\n?/g,'\n').trim().split('\n');
  const header=/^\s*(?:\[|\()?\s*(?:final\s+)?(intro|verse|pre[- ]?chorus|chorus|refrain|hook|bridge|break|solo|outro)\s*\d*\s*(?:[-–—]\s*([^\[\]\)]{1,64}?))?\s*(?:\]|\))?\s*(?:\(?[x×]\s*([1-4])\s*[\]\)]?)?\s*(?::\s*(.*))?$/i;
  const rows=[];
  let current=null,explicit=false;
  for(const line of lines){
   const match=line.match(header);
   if(match){
    const name=match[1].toLowerCase().replace(/[ -]/g,'');
    const type=name==='refrain'?'Chorus':kinds.find(k=>k.toLowerCase().replace('-','')===name);
    current=make(type,(match[4]||'').trim());current.direction=(match[2]||'').trim();current.repeat=+(match[3]||1);
    rows.push(current);explicit=true
   }else if(!line.trim()&&!explicit)current=null;
   else if(line.trim()||current){
    if(!current){current=make();rows.push(current)}
    current.lyrics+=(current.lyrics?'\n':'')+line
   }
  }
  for(const part of rows)part.lyrics=part.lyrics.trim();
  // Repeated, identical unlabelled stanzas are often the refrain.
  if(!explicit){
   const repeats=new Map();
   for(const part of rows)repeats.set(part.lyrics,(repeats.get(part.lyrics)||0)+1);
   for(const part of rows)if(repeats.get(part.lyrics)>1)part.type='Chorus'
  }
  return rows
 }


 // Text keeps repeat counts and chorus links intact. Only consumers that need
 // the complete song (Director and captions) receive expanded words.
 function lyricsText(parts,expand=false){
  if(!parts.some(p=>p.lyrics?.trim()||p.direction?.trim()))return '';
  let chorus='';
  return parts.flatMap(p=>{
   const count=Math.min(4,Math.max(1,Math.trunc(+p.repeat)||1));
   let words=p.lyrics?.trim()||'';
   if(p.type==='Chorus')chorus=words=words||(expand?chorus:'');
   const tag='['+p.type+(p.direction?.trim()?' - '+p.direction.trim():'')+']';
   const suffix=!expand&&count>1?' x'+count:'';
   return Array(expand?count:1).fill(tag+suffix+(words?'\n'+words:''))
  }).join('\n\n')
 }
 function words(settings){
  const f=drafts.music;
  const s=settings||(f&&{musicMode:f.musicMode.value,lyrics:f.lyrics.value,sections:f.sections.value});
  if(!s)return '';
  if(s.musicMode==='advanced'&&Array.isArray(s.sections))return lyricsText(s.sections,true);
  return s.lyrics||''
 }
 function transferCues(next,previous){
  // Match unchanged sections first, so inserting a verse doesn't shift all singers.
  const remaining=new Set(previous),matches=new Map();
  for(const part of next){
   const exact=previous.find(p=>remaining.has(p)&&p.type===part.type&&p.lyrics.trim()===part.lyrics);
   if(exact){matches.set(part,exact);remaining.delete(exact)}
  }
  next.forEach((part,i)=>{
   const same=previous[i],similar=[...remaining].filter(p=>p.type===part.type);
   const old=matches.get(part)||(similar.includes(same)?same:similar.length===1?similar[0]:null);
   if(old){
    remaining.delete(old);part.vocalStyle=old.vocalStyle;part.delivery=old.delivery
   }
  });
  return next
 }
 function mount({panel,field,select,number,optional,seed,attach}){
  panel.classList.add('msPanel');
  const f=drafts.music;
  const mode=el('input');mode.type='hidden';mode.value='advanced';mode.id='music-musicMode';f.musicMode=mode;
  const modes=el('div','msModes');
  const prompt=field('prompt','Style prompt','text','','Genre, atmosphere, instruments and mood…');
  const lyrics=field('lyrics','Song lyrics','text','','Write or paste original lyrics here. Leave blank for an instrumental.');
  const arrangement=SongSections.create({fields:f,mode,kinds,voices,delivery,make,parseLyrics,pair,tip,buttonText,inputEvent,lyricsText,transferCues});
  arrangement.start();
  for(const [id,title] of [['advanced','Sections'],['simple','Text']]){
   const tab=button(title,()=>{
    if(id===mode.value)return;
    const previous=f.sections.value,plain=lyricsText(previous);
    if(id==='advanced'){
     const next=parseLyrics(f.lyrics.value);
     if(plain!==f.lyrics.value){
      if(next.length>24)return notice('Use up to 24 sections, or keep editing in Text.');
      f.sections.value=transferCues(next,previous)
     }
     if(!f.sections.value.length)arrangement.start()
    }else{
     if(plain.length>6000)return notice('Shorten the song before switching to Text.');
     f.lyrics.value=plain
    }
    mode.value=id;inputEvent(mode);controls()
   },'msMode');
   tab.dataset.mode=id;modes.append(tab)
  }
  const operation=select('musicOperation','Music session','generate',{generate:'New song',extend:'Extend a track',replace:'Replace a region',remix:'Mix a recording'});
  operation.className='swOperation';
  const toolbar=el('div','swToolbar'),history=el('div','swHistory');
  const historyButton=(name,path,fn)=>{
   const b=button('',fn,'swIcon');b.disabled=true;b.title=name;b.setAttribute('aria-label',name);
   paths[name]=path;b.append(glyph(name));return b
  };
  const undo=historyButton('Undo lyric edit','M9 4 3 10l6 6 M3 10h10a7 7 0 0 1 7 7v2',arrangement.undo);
  const redo=historyButton('Redo lyric edit','M15 4l6 6-6 6 M21 10H11a7 7 0 0 0-7 7v2',arrangement.redo);
  arrangement.box.addEventListener('songhistory',e=>{
   undo.disabled=!e.detail.canUndo;redo.disabled=!e.detail.canRedo
  });
  history.append(undo,redo);toolbar.append(operation,history);
  const model=select('musicModel','ACE-Step','music',models);
  const guide=attach('source','Guide recording','audio',1,false);
  const guideTitle=guide.querySelector('label'),opTip=tip('');
  const timeline=pair(number('regionStart','Start · s',0,0,1800),number('crossfade','Crossfade · s',.5,0,3));
  f.regionStart.step=f.crossfade.step=.01;
  const duration=number('duration','Length · s',30,10,300),tempo=number('bpm','BPM',120,30,240);
  const keys={};
  for(const note of ['C','C#','Db','D','D#','Eb','E','F','F#','Gb','G','G#','Ab','A','A#','Bb','B'])for(const type of ['major','minor'])keys[note+' '+type]=note+' '+type;
  const presets=el('div','msChips');
  for(const [title,voice,style] of [['Intimate','female','soft'],['Anthem','choir','powerful'],['Rough edge','male','gritty'],['Duet','duet','melodic'],['Rap','auto','rap']]){
   const chip=buttonText(title,()=>{f.vocalStyle.value=voice;f.delivery.value=style;inputEvent(f.delivery);controls()});
   chip.dataset.voice=voice;chip.dataset.delivery=style;presets.append(chip)
  }
  const voice=pair(select('vocalStyle','Vocals','auto',voices),select('delivery','Delivery','auto',delivery));
  const voiceGroup=el('div','msVoice');voiceGroup.append(voice);
  const lang={en:'English',es:'Spanish',de:'German',fr:'French',it:'Italian',ja:'Japanese',ko:'Korean',zh:'Chinese',pt:'Portuguese',ru:'Russian',unknown:'Other'};
  for(const id of 'ar az bg bn ca cs da el fa fi he hi hr ht hu id is la lt ms ne nl no pa pl ro sa sk sr sv sw ta te th tl tr uk ur vi yue'.split(' ')){
   try{lang[id]=new Intl.DisplayNames(['en'],{type:'language'}).of(id)}catch{lang[id]=id}
  }
  const time=pair(tempo,select('keyscale','Key','C major',keys),duration);time.className='swTime';
  optional('Language, meter & seed',
   pair(select('language','Language','en',lang),select('timesignature','Beats per bar','4',{2:2,3:3,4:4,6:6})),seed());
  const notes=panel.lastElementChild;
  f.musicOperation.addEventListener('change',()=>{
   if(f.musicOperation.value==='remix'&&!f.prompt.value.trim())f.prompt.value='New mix';
   else if(f.musicOperation.value!=='remix'&&f.prompt.value==='New mix')f.prompt.value='';
   controls()
  });
  const singer=attach('reference','Singer sample · 5–10 s','audio',1,false),auth=el('label','msCheck'),ack=el('input');
  ack.type='checkbox';ack.id='music-authorized';auth.append(ack,el('span','','I have permission to sing with this voice.'));
  const backing=attach('backing','Backing track','audio',1,false);
  const layer=pair(select('backingMode','Backing','layer',{layer:'Layer',replace:'Replace bed'}),number('backingGain','Backing · dB',-6,-36,12));
  const sliders={};
  function fader(key,name,min=-36,max=12,unit='dB'){
   const pan=key.endsWith('Pan');
   const field=number(key,pan?'Pan':name,0,min,max),slider=el('input');
   field.classList.add('msFader');
   if(pan)field.classList.add('msPan');
   slider.type='range';slider.min=min;slider.max=max;slider.step=1;slider.value=0;
   const label=name+(pan?' pan':unit==='dB'?' gain in decibels':' percentage');
   slider.setAttribute('aria-label',label);
   f[key].setAttribute('aria-label',label+' value');
   slider.oninput=()=>{f[key].value=slider.value;controls()};
   field.insertBefore(slider,f[key]);field.append(el('span','',unit));
   sliders[key]=slider;
   return field
  }
  const pan=(key,name)=>fader(key+'Pan',name,-100,100,'C');
  const strip=(key,name)=>[fader(key+'Gain',name),pan(key,name)];
  optional('Singer & backing',presets,tip('An authorized voice sample converts the isolated lead using Seed-VC. The backing starts at zero.'),singer,auth,backing,layer,pan('backing','Backing'));
  const samples=panel.lastElementChild;
  const stems=select('stem','Export','mix',{mix:'Full mix',vocals:'Vocal stem',instrumental:'Instrumental stem',
   drums:'Drums',bass:'Bass',other:'Other instruments'});
  const stemHint=tip('');
  optional('Stem mixer',select('separator','Separation','mdx',{mdx:'MDX · Vocals and music',spleeter4:'Spleeter · Four stems'}),
   ...strip('lead','Vocals'),...strip('bed','Music'),...strip('drum','Drums'),...strip('bass','Bass'),
   ...strip('other','Other'),tip('Pan from −100 left to +100 right. Zero keeps the original stereo image.'),stemHint);
  const mixer=panel.lastElementChild;
  optional('Mix & mastering',pair(number('masterGain','Master · dB',0,-36,12),select('effect','Color','clean',{clean:'Natural',warm:'Warm',bright:'Air',punch:'Punch',space:'Echo'})),
   pair(number('fadeIn','Fade in · s',0,0,15),number('fadeOut','Fade out · s',0,0,15)),
   select('loudness','Loudness target','dry',{dry:'Keep original level',stream:'Streaming · −14 LUFS',cinema:'Broadcast · −23 LUFS'}));
  const master=panel.lastElementChild;
  const processing=['eqLow','eqMid','eqHigh','compression','reverb'];
  optional('EQ, compression & reverb',fader('eqLow','Low',-12,12),fader('eqMid','Mid',-12,12),fader('eqHigh','High',-12,12),
   tip('Tone controls at 120 Hz, 1.5 kHz and 8 kHz.'),
   fader('compression','Comp.',0,100,'%'),fader('reverb','Reverb',0,100,'%'),
   tip('Compression evens out peaks. Reverb blends in a stereo room. Both are off at zero.'),
   buttonText('Reset processing',()=>{for(const key of processing)f[key].value=0;inputEvent(f.eqLow);controls()}));
  master.append(panel.lastElementChild);
  f.fadeIn.step=f.fadeOut.step=.1;

  const takes=select('takes','Takes','1',{1:'1 take',2:'2 takes',3:'3 takes',4:'4 takes'});
  takes.className='swTakes';
  const takeButtons=el('div','swChoices');
  takeButtons.setAttribute('role','group');takeButtons.setAttribute('aria-label','Number of takes');
  for(let i=1;i<=4;i++){
   const b=button(String(i),()=>{f.takes.value=String(i);inputEvent(f.takes)},'swChoice');
   b.setAttribute('aria-label',i===1?'1 take':i+' takes');takeButtons.append(b)
  }
  takes.append(takeButtons);
  const format=select('format','Format','mp3',{mp3:'MP3 · 320k',flac:'FLAC',wav:'WAV · 24-bit'});
  const explain=tip(''),setup=el('div','swSetup'),modelName=el('span');
  optional('Model and file format',pair(model,format),stems,notes,explain);
  const options=panel.lastElementChild,summary=options.querySelector('summary');
  summary.replaceChildren(glyph('sliders'),modelName,glyph('down'));
  summary.title='Model, file format, language, meter and seed';
  options.classList.add('swSettings');
  const sound=el('section','swSound glass'),swLyrics=el('section','swLyrics glass');
  const soundTitle=el('div','swTitle'),lyricsTitle=el('div','swTitle');
  soundTitle.append(glyph('sliders'),el('h2','','Sound'));
  lyricsTitle.append(glyph('create'),el('h2','','Lyrics'),modes);
  const suggestions=el('div','swStarters'),inspire=button('Inspire me',()=>{
   const other=songs.map((s,i)=>i).filter(i=>songs[i][2]!==f.prompt.value);
   songIdea(other[Math.floor(Math.random()*other.length)])
  },'swInspire');
  inspire.prepend(glyph('stars'));inspire.title='Try a different style, key and tempo';
  for(const [i,name] of ['Synth-pop','Cinematic','Ambient','Funk'].entries()){
   const b=buttonText(name,()=>songIdea(i));
   b.title=songs[i][2]+' · '+songs[i][3]+' BPM · '+songs[i][4];suggestions.append(b)
  }
  soundTitle.append(inspire);
  const sourceArea=el('div','swSource'),advanced=el('div','swMix'),mixerTitle=el('div','swTitle');
  mixerTitle.append(glyph('sliders'),el('h2','','Mixer'));
  sourceArea.append(opTip,guide,timeline);
  advanced.append(mixerTitle,samples,mixer,master);
  const extraGuide=el('details','more swGuide'),guideSummary=el('summary','','Guide recording');
  guideSummary.prepend(glyph('music'));guideSummary.append(glyph('down'));extraGuide.append(guideSummary);
  const textHint=tip('Use [Verse] and [Chorus] to mark sections. Leave the lyrics empty for an instrumental.');
  const textCount=el('span');textHint.append(textCount);
  lyrics.className='swText';lyrics.append(textHint);
  const extras=el('div','swExtras');
  extras.append(extraGuide,advanced);
  setup.append(soundTitle,mode,prompt,suggestions,voiceGroup,time,takes,options,extras);
  sound.append(setup);swLyrics.append(lyricsTitle,lyrics,arrangement.box);
  panel.replaceChildren(sound,swLyrics);
  view={panel,model,mode,modes,lyrics,arrangement,time,timeline,voiceGroup,presets,notes,guideTitle,opTip,auth,ack,layer,takes,explain,reference:null,sliders,stemHint,
    setup,sourceArea,extraGuide,extras,advanced,mixerTitle,swLyrics,lyricsTitle,toolbar,history,takeButtons,options,modelName,textCount,inspire,suggestions,soundTitle};
  sync()
 }

 function activate(){
  $('heading').textContent='Music';
  $('songTools').replaceChildren(view.toolbar);
  view.setup.parentNode.scrollTop=0;
  sync()
 }
 function addDirector(button){
  button.title='Music video director';button.setAttribute('aria-label',button.title);
  view.toolbar.insertBefore(button,view.history)
 }
 function label(){
  const f=drafts.music;
  if(f.musicOperation.value==='remix')return 'Export mix';
  return 'Generate '+f.takes.value+(f.takes.value==='1'?' take':' takes')
 }
 function sync(){
  if(!view||!drafts.music)return;
  const f=drafts.music,a=attachments.music,v=view;
  const op=f.musicOperation.value,remix=op==='remix',advanced=v.mode.value==='advanced',source=op!=='generate';
  const singer=a.reference.items[0];
  const four=f.separator.value==='spleeter4';
  for(const option of f.stem.options)if(['drums','bass','other'].includes(option.value)){
   option.disabled=option.hidden=!four;
   if(option.selected&&!four)f.stem.value='mix'
  }
  for(const [key,slider] of Object.entries(v.sliders)){
   const field=slider.parentElement;
   field.hidden=key==='backingPan'?!a.backing.items.length:key.startsWith('bed')?four:/^(drum|bass|other)/.test(key)&&!four;
   slider.value=f[key].value||0;
   const pan=key.endsWith('Pan');
   if(pan)field.lastElementChild.textContent=+slider.value<0?'L':+slider.value>0?'R':'C';
   slider.setAttribute('aria-valuetext',pan?(+slider.value===0?'Center':Math.abs(+slider.value)+(+slider.value<0?' left':' right')):slider.value+' '+field.lastElementChild.textContent)
  }
  v.stemHint.textContent=four?'The Spleeter pack separates four channels on CPU. Export the full mix or choose one stem below.':
   'MDX runs when you adjust levels, change singers or export a stem. Choose Spleeter for drums and bass.';
  if(singer!==v.reference){v.ack.checked=false;v.reference=singer}
  v.auth.hidden=!singer;v.layer.hidden=!a.backing.items.length;
  if(!f.musicModel.value)f.musicModel.value='music';

  const host=source?v.setup:v.extraGuide;
  if(v.sourceArea.parentNode!==host){
   if(source)host.insertBefore(v.sourceArea,v.suggestions);
   else host.append(v.sourceArea)
  }
  v.extraGuide.hidden=source;v.extras.hidden=remix;
  v.extraGuide.querySelector('summary').classList.toggle('swLoaded',!!a.source.items.length);
  v.auth.closest('details').querySelector('summary').classList.toggle('swLoaded',!!singer||!!a.backing.items.length);v.mixerTitle.hidden=!remix;
  if(v.advanced.parentNode!==(remix?v.swLyrics:v.extras)){
   (remix?v.swLyrics:v.extras).append(v.advanced);
   if(remix)v.advanced.querySelectorAll(':scope > details:not(:first-of-type)').forEach(d=>d.open=true)
  }
  v.advanced.classList.toggle('swFullMix',remix);
  v.lyricsTitle.hidden=v.suggestions.hidden=v.inspire.hidden=remix;
  v.history.hidden=remix||!advanced;
  v.modelName.textContent=remix?'Output · '+f.format.value.toUpperCase():
   'ACE-Step '+models[f.musicModel.value]+' · '+f.format.value.toUpperCase();
  v.textCount.textContent=f.lyrics.value.length+' / 6,000';
  Array.from(v.suggestions.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(songs[i][2]===f.prompt.value)));
  for(const b of v.takeButtons.children)b.setAttribute('aria-pressed',String(b.textContent===f.takes.value));
  v.model.hidden=v.time.hidden=v.voiceGroup.hidden=v.notes.hidden=v.takes.hidden=v.modes.hidden=remix;
  v.lyrics.hidden=remix||advanced;v.arrangement.box.hidden=remix||!advanced;
  for(const tab of v.modes.children)tab.setAttribute('aria-pressed',String(tab.dataset.mode===v.mode.value));
  for(const chip of v.presets.children)chip.setAttribute('aria-pressed',String(chip.dataset.voice===f.vocalStyle.value&&chip.dataset.delivery===f.delivery.value));
  a.source.required=source;
  v.guideTitle.firstChild.textContent=source?'Original track':'Guide recording';
  v.guideTitle.querySelector('em').hidden=source;
  v.timeline.hidden=!(op==='replace'||op==='extend');
  f.regionStart.parentElement.hidden=op!=='replace';
  f.duration.parentElement.querySelector('label').textContent=op==='extend'?'Add · s':op==='replace'?'Region · s':'Length · s';
  f.prompt.parentElement.querySelector('label').textContent=remix?'Mix name':'Style prompt';
  f.prompt.placeholder=remix?'Name this mix…':'Genre, atmosphere, instruments and mood…';
  v.opTip.hidden=!source;
  v.opTip.textContent=({extend:'Generate a new ending using the last bars as a guide. The crossfade overlaps both tracks.',
    replace:'Choose a start and length. Generate a guided take and crossfade the edges into a copy of the track.',
    remix:'Use the original recording without generating new music. Add effects, mix or export a stem.'})[op]||'';
  v.explain.textContent=remix?'The original stays untouched.':
    (f.musicModel.value.includes('xl')?'XL models need more memory. ':'')+
    (f.takes.value==='1'?'Use original lyrics and authorized audio.':'Each take is a separate Library item with its own seed.')
 }
 function required(){
  const f=drafts.music,a=attachments.music;
  const keys=[f.musicOperation.value==='remix'?'edit':f.musicModel.value];
  if(f.musicOperation.value!=='generate'||f.format.value==='wav'||f.stem.value!=='mix'||a.reference.items.length||
    a.backing.items.length||+f.masterGain.value||+f.fadeIn.value||+f.fadeOut.value||+f.leadGain.value||
    +f.bedGain.value||f.effect.value!=='clean'||f.loudness.value!=='dry'||
    ['leadPan','bedPan','eqLow','eqMid','eqHigh','compression','reverb'].some(k=>+f[k].value))keys.push('edit');
  if(f.separator.value==='spleeter4')keys.push('spleeter4','edit');
  else if(f.stem.value!=='mix'||a.reference.items.length||+f.leadGain.value||+f.bedGain.value||+f.leadPan.value||+f.bedPan.value||
    (a.backing.items.length&&f.backingMode.value==='replace'))keys.push('mdx');
  if(a.reference.items.length)keys.push('voice');
  return keys.find(k=>!state.available[k])||keys[0]
 }
 function controlsMusic(){
  sync();
  const f=drafts.music,key=required(),mix=f.musicOperation.value==='remix';
  const names={voice:'Seed-VC',mdx:'MDX Inst HQ 3',spleeter4:'Spleeter · 4 stems'};
  const missing=online&&!state.available[key];
  $('warning').hidden=!missing;
  $('warning').textContent=!missing?'':key==='edit'?'Install FFmpeg and FFprobe for mixing.':
   'Choose '+(names[key]||'ACE-Step '+models[key])+' in Models to enable this render.';
  $('info').textContent=f.format.value.toUpperCase()+(mix?'':' · '+f.duration.value+' s')+
   (!mix&&+f.takes.value>1?' · '+f.takes.value+' takes':'')+' · Music folder';
  return key
 }
 function payload(s){
  sync();
  if(s.assets.reference?.length&&!view.ack.checked){
   view.auth.closest('details').open=true;view.ack.focus();throw Error('Confirm you have permission to use this singer.')
  }
  if(s.assets.reference?.length)s.authorized=true;
  if(s.separator==='mdx')s.drumGain=s.bassGain=s.otherGain=s.drumPan=s.bassPan=s.otherPan=0;
  else s.bedGain=s.bedPan=0;
  if(s.musicOperation==='remix')s.takes='1';
  // Hidden Text contents must never resurrect deleted sections on render.
  if(s.musicMode!=='advanced')s.sections=[];
  else s.lyrics='';
  s.takes=+s.takes;
  return s
 }
 async function render(payload){
  const {takes=1,...song}=payload;
  if(!Number.isInteger(takes)||takes<1||takes>4)throw Error('Choose between 1 and 4 takes.');
  if(state.jobs.filter(live).length+takes>10)throw Error('There is not enough room in the queue for these takes.');
  let result;
  const first=song.seed??crypto.getRandomValues(new Uint32Array(1))[0];
  for(let i=0;i<takes;i++){
   try{
    if(takes>1){importLabel='Queueing take '+(i+1)+' of '+takes+'…';controls()}
    result=await api('render',{...song,take:i+1,seed:(first+i)>>>0})
   }catch(error){
    if(!i)throw error;
    notice(i+' of '+takes+' takes queued. '+error.message);break
   }
  }
  return result
 }
 function restore(s){
  if(!view||!drafts.music)return;
  view.ack.checked=false;
  const f=drafts.music;
  f.musicMode.value=s.musicMode||(s.sections?.length?'advanced':'simple');
  if(!Array.isArray(s.sections)){
   f.sections.value=[];
   if(f.musicMode.value==='advanced'){
    if(parseLyrics(f.lyrics.value).length>24)f.musicMode.value='simple';
    else view.arrangement.start()
   }
  }
  view.arrangement.resetHistory();
  sync()
 }
 return {mount,activate,addDirector,label,words,controls:controlsMusic,payload,render,restore,parseLyrics}
})();
