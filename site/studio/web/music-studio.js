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

 function composer(fields,mode){
  const box=el('div','msComposer'),header=el('div','msBar'),list=el('div','msList'),count=el('span');
  const footer=el('div','msBar'),hint=tip('Section cues guide the singer. Exact delivery can vary. Empty choruses repeat earlier words.');
  const importText=buttonText('Paste lyrics',paste);
  header.append(el('strong','','Arrangement'),count,importText);
  footer.append(buttonText('+ Verse',()=>insert(make())),buttonText('+ Chorus',()=>insert(make('Chorus'))),
    buttonText('+ Section',()=>insert(make('Bridge'))));
  box.append(header,list,footer,hint);
  let rows=[],dragged=null;
  function changed(){inputEvent(mode)}
  function insert(part,i=rows.length){
   if(rows.length>=24)return notice('Use up to 24 sections.');
   rows.splice(i,0,part);draw(i);changed();
   list.children[i].querySelector('textarea').focus()
  }
  function move(from,to){
   if(to<0||from<0||from===to||to>=rows.length)return;
   rows.splice(to,0,rows.splice(from,1)[0]);draw(to);changed();
   list.children[to].querySelector('summary').focus()
  }
  function paste(){
   const modal=el('dialog','msPaste'),text=el('textarea');
   text.maxLength=6000;text.value=fields.lyrics.value;
   text.setAttribute('aria-label','Paste original lyrics');
   text.placeholder='[Verse 1]\n…\n\n[Chorus]\n…\n\n[Verse 2]\n…\n\n[Chorus]';
   const note=tip('Use headings such as [Verse] and [Chorus], or put blank lines between stanzas. Empty chorus sections reuse the previous chorus.');
   const preview=el('p','msPreview');
   function inspect(){
    const parts=parseLyrics(text.value);
    preview.textContent=parts.length?parts.length+' section'+(parts.length===1?'':'s')+' · '+parts.map(x=>x.type+(x.repeat>1?' ×'+x.repeat:'')).join(' / '):'Paste your lyrics to preview sections.';
    apply.disabled=!parts.length||parts.length>24
   }
   const apply=button('Replace sections',()=>{
    rows=parseLyrics(text.value);fields.lyrics.value=text.value;draw(0);changed();modal.close()
   },'small msApply');
   text.oninput=inspect;
   modal.append(el('h2','','Arrange lyrics'),note,text,preview,pair(button('Cancel',()=>modal.close(),'small'),apply));
   modal.onclose=()=>modal.remove();modal.onkeydown=e=>e.stopPropagation();
   document.body.append(modal);inspect();modal.showModal();text.focus();text.select()
  }
  function draw(open=0){
   list.replaceChildren();count.textContent=rows.length+' / 24';
   rows.forEach((part,i)=>{
    const card=el('details','msSection'),summary=el('summary'),handle=el('span','msGrip','⠿');
    const label=el('strong'),lines=el('span','msLines'),number=el('span','msNumber',String(i+1).padStart(2,'0'));
    const title=()=>{
     const n=part.lyrics.trim().split(/\n/).filter(l=>l.trim()).length;
     label.textContent=part.type+(part.repeat>1?' ×'+part.repeat:'');
     lines.textContent=n?n+(n===1?' line':' lines'):part.type==='Chorus'&&rows.slice(0,i).some(r=>r.type==='Chorus'&&r.lyrics.trim())?'Repeat':'Music'
    };
    handle.draggable=true;handle.title='Drag to rearrange';
    handle.ondragstart=e=>{dragged=part;e.dataTransfer.setData('text/plain',String(i+1));e.dataTransfer.effectAllowed='move'};
    handle.ondragend=()=>{dragged=null;for(const row of list.children)row.classList.remove('msOver')};
    card.ondragover=e=>{if(dragged){e.preventDefault();card.classList.add('msOver')}};
    card.ondragleave=e=>{if(!card.contains(e.relatedTarget))card.classList.remove('msOver')};
    card.ondrop=e=>{if(!dragged)return;e.preventDefault();e.stopPropagation();move(rows.indexOf(dragged),i);dragged=null;card.classList.remove('msOver')};
    title();summary.append(handle,number,label,lines,glyph('down'));card.open=i===open;
    const body=el('div','msBody'),words=el('textarea');
    function choice(field,name,items){
     const wrapper=el('label','msField',name),select=el('select');select.setAttribute('aria-label',name);
     for(const [value,text] of Object.entries(items))select.add(new Option(text,value));
     select.value=part[field];select.oninput=()=>{
      part[field]=field==='repeat'?+select.value:select.value;title();placeholder()
     };
     wrapper.append(select);return wrapper
    }
    function placeholder(){words.placeholder=part.type==='Chorus'?'Enter the chorus or reuse the previous chorus.':'Lyrics · Leave empty for an instrumental section.'}
    words.value=part.lyrics;words.maxLength=6000;words.setAttribute('aria-label','Section lyrics');placeholder();
    words.oninput=()=>{part.lyrics=words.value;title()};
    const direction=el('input');direction.maxLength=64;direction.value=part.direction;
    direction.setAttribute('aria-label','Performance cue');direction.placeholder='Cue · e.g. hushed harmonies';
    direction.oninput=()=>{part.direction=direction.value};
    const actions=el('div','msBar');
    const up=buttonText('↑',()=>move(i,i-1)),down=buttonText('↓',()=>move(i,i+1));
    up.setAttribute('aria-label','Move up');down.setAttribute('aria-label','Move down');
    up.disabled=i===0;down.disabled=i===rows.length-1;
    actions.append(up,down,buttonText('Copy',()=>insert({...part},i+1)),buttonText('Remove',()=>{
     rows.splice(i,1);draw(Math.min(rows.length-1,i));changed()
    }));
    body.append(pair(choice('type','Section',Object.fromEntries(kinds.map(k=>[k,k]))),choice('repeat','Repeat',{1:'Once',2:'Twice',3:'3 times',4:'4 times'})),
     words,pair(choice('vocalStyle','Singer',voices),choice('delivery','Delivery',delivery)),direction,actions);
    card.append(summary,body);list.append(card)
   })
  }
  fields.sections={
   checkValidity:()=>true,
   get value(){return rows.map(p=>({...p}))},
   set value(parts){
    rows=Array.isArray(parts)?parts.slice(0,24).filter(x=>x&&typeof x==='object').map(x=>({...make(),...x,
      lyrics:typeof x.lyrics==='string'?x.lyrics:'',type:kinds.includes(x.type)?x.type:'Verse'})):[];
    draw()
   }
  };
  draw();
  return {box,plain(){
    let chorus='';
    return rows.flatMap(r=>{
     if(r.type==='Chorus')chorus=r.lyrics.trim()||chorus;
     const words=r.type==='Chorus'?chorus:r.lyrics.trim();
     const tag='['+r.type+(r.direction?' - '+r.direction:'')+']';
     return Array.from({length:Math.min(4,Math.max(1,+r.repeat||1))},()=>tag+(words?'\n'+words:''))
    }).join('\n\n')
   },start(){
    if(rows.length)return;
    const parts=parseLyrics(fields.lyrics.value);
    rows=parts.length&&parts.length<=24?parts:[make(),make('Chorus')];draw()
  }}
 }

 function mount({panel,field,row,select,number,optional,seed,attach}){
  panel.classList.add('msPanel');
  const f=drafts.music;
  const mode=el('input');mode.type='hidden';mode.value='simple';mode.id='music-musicMode';f.musicMode=mode;
  const modes=el('div','msModes');
  const prompt=field('prompt','Describe the sound','text','','Genre, atmosphere, instruments and mood…');
  const lyrics=field('lyrics','Lyrics · Optional','text','','Paste original lyrics, or leave blank for an instrumental.');
  const arrangement=composer(f,mode);
  let lastSimple=null;
  for(const [id,title] of [['simple','Simple'],['advanced','Advanced']]){
   const tab=button(title,()=>{
    if(id===mode.value)return;
    if(id==='advanced'){
     const next=parseLyrics(f.lyrics.value);
     if(next.length>24&&lastSimple!==f.lyrics.value)return notice('Use up to 24 sections, or keep this song in Simple.');
     if(lastSimple!==null&&lastSimple!==f.lyrics.value){
      const previous=f.sections.value;
      f.sections.value=next.map((r,i)=>previous[i]?.type===r.type?
       {...r,vocalStyle:previous[i].vocalStyle,delivery:previous[i].delivery}:r)
     }
    }else{
     const plain=arrangement.plain();
     if(plain.length>6000)return notice('Shorten the repeated sections before switching to Simple.');
     f.lyrics.value=f.sections.value.some(r=>r.lyrics.trim()||r.direction)?plain:'';
     lastSimple=f.lyrics.value
    }
    mode.value=id;if(id==='advanced')arrangement.start();inputEvent(mode);controls()
   },'msMode');
   tab.dataset.mode=id;modes.append(tab)
  }
  const operation=select('musicOperation','Session','generate',{generate:'New song',extend:'Extend a track',replace:'Replace a region',remix:'Mix a recording'});
  const model=select('musicModel','ACE-Step','music',models);
  const guide=attach('source','Guide recording','audio',1,false);
  const guideTitle=guide.querySelector('label'),opTip=tip('');
  const timeline=pair(number('regionStart','Start · s',0,0,1800),number('crossfade','Crossfade · s',.5,0,3));
  f.regionStart.step=f.crossfade.step=.01;
  panel.append(modes,mode,pair(operation,model),opTip,prompt,lyrics,arrangement.box);
  const duration=number('duration','Seconds',30,10,300),tempo=number('bpm','Tempo · BPM',120,30,240);
  const time=pair(duration,tempo);panel.append(time,timeline,guide);
  const keys={};
  for(const note of ['C','C#','Db','D','D#','Eb','E','F','F#','Gb','G','G#','Ab','A','A#','Bb','B'])for(const type of ['major','minor'])keys[note+' '+type]=note+' '+type;
  const presets=el('div','msChips');
  for(const [title,voice,style] of [['Intimate','female','soft'],['Anthem','choir','powerful'],['Rough edge','male','gritty'],['Duet','duet','melodic'],['Rap','auto','rap']]){
   const chip=buttonText(title,()=>{f.vocalStyle.value=voice;f.delivery.value=style;inputEvent(f.delivery);controls()});
   chip.dataset.voice=voice;chip.dataset.delivery=style;presets.append(chip)
  }
  const voice=pair(select('vocalStyle','Singer','auto',voices),select('delivery','Delivery','auto',delivery));
  const voiceGroup=el('div','msVoice');voiceGroup.append(voice,presets);panel.append(voiceGroup);
  const lang={en:'English',es:'Spanish',de:'German',fr:'French',it:'Italian',ja:'Japanese',ko:'Korean',zh:'Chinese',pt:'Portuguese',ru:'Russian',unknown:'Other'};
  for(const id of 'ar az bg bn ca cs da el fa fi he hi hr ht hu id is la lt ms ne nl no pa pl ro sa sk sr sv sw ta te th tl tr uk ur vi yue'.split(' ')){
   try{lang[id]=new Intl.DisplayNames(['en'],{type:'language'}).of(id)}catch{lang[id]=id}
  }
  optional('Key, language & seed',select('keyscale','Key','C major',keys),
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
  optional('Singer & backing',tip('An authorized voice sample converts the isolated lead using Seed-VC. The backing starts at zero.'),singer,auth,backing,layer,pan('backing','Backing'));
  const stems=select('stem','Export','mix',{mix:'Full mix',vocals:'Vocal stem',instrumental:'Instrumental stem',
   drums:'Drums',bass:'Bass',other:'Other instruments'});
  const stemHint=tip('');
  optional('Stem mixer',select('separator','Separation','mdx',{mdx:'MDX · Vocals and music',spleeter4:'Spleeter · Four stems'}),
   ...strip('lead','Vocals'),...strip('bed','Music'),...strip('drum','Drums'),...strip('bass','Bass'),
   ...strip('other','Other'),tip('Pan from −100 left to +100 right. Zero keeps the original stereo image.'),stemHint);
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
  panel.append(pair(select('format','Format','mp3',{mp3:'MP3 · 320k',flac:'FLAC',wav:'WAV · 24-bit'}),takes),stems);
  const explain=tip('');panel.append(explain);
  view={panel,model,mode,modes,lyrics,arrangement,time,timeline,voiceGroup,presets,notes,guideTitle,opTip,auth,ack,layer,takes,explain,reference:null,sliders,stemHint};
  sync()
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
  v.model.hidden=v.time.hidden=v.voiceGroup.hidden=v.notes.hidden=v.takes.hidden=v.modes.hidden=remix;
  v.lyrics.hidden=remix||advanced;v.arrangement.box.hidden=remix||!advanced;
  for(const tab of v.modes.children)tab.setAttribute('aria-pressed',String(tab.dataset.mode===v.mode.value));
  for(const chip of v.presets.children)chip.setAttribute('aria-pressed',String(chip.dataset.voice===f.vocalStyle.value&&chip.dataset.delivery===f.delivery.value));
  a.source.required=source;
  v.guideTitle.firstChild.textContent=source?'Original track':'Guide recording';
  v.guideTitle.querySelector('em').hidden=source;
  v.timeline.hidden=!(op==='replace'||op==='extend');
  f.regionStart.parentElement.hidden=op!=='replace';
  f.duration.parentElement.querySelector('label').textContent=op==='extend'?'Add · s':op==='replace'?'Region · s':'Seconds';
  f.prompt.parentElement.querySelector('label').textContent=remix?'Mix name':'Describe the sound';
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
  if(s.musicMode!=='advanced')s.sections=[];
  else if(s.sections.length)s.lyrics='';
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
  if(s.musicMode==='advanced'&&!s.sections?.length)view.arrangement.start();
  sync()
 }
 return {mount,controls:controlsMusic,payload,render,restore,parseLyrics}
})();
