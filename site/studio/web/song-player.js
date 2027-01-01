'use strict';
// Songwriter's sole audio element serves both sides of a comparison and all local previews.
window.SongPlayer=(()=>{
 let dock;
 const audioFile=/\.(?:mp3|wav|flac|m4a|ogg|aac|opus)$/i;
 const pending=j=>!!j&&live(j);
 const shortTime=seconds=>{
  const n=Math.floor(Math.max(0,Number.isFinite(seconds)?seconds:0));
  return Math.floor(n/60)+':'+String(n%60).padStart(2,'0')
 };
 const fmt=name=>(name?.split('.').pop()||'').toUpperCase();
 const safeTitle=j=>String(j.settings.title||j.settings.songTitle||j.settings.prompt||j.file||'Untitled song').trim();
 const tag=j=>['Take '+(j.settings.take||1),fmt(j.file)||j.settings.format?.toUpperCase()].filter(Boolean).join(' · ');
 const iconPaths={
  play:'M6 4 20 12 6 20Z',pause:'M6 5h4v14H6zM14 5h4v14h-4z',
  volume:'M3 9h4l5-4v14l-5-4H3z M16 9q3 3 0 6m3-9q6 6 0 12',
  mute:'M3 9h4l5-4v14l-5-4H3z M16 9l6 6m0-6-6 6',
  more:'M5 12h.1M12 12h.1M19 12h.1',
  close:'M6 6l12 12M6 18 18 6',down:'M6 9l6 6 6-6',
  reuse:'M3 11a9 9 0 1 1 3 8M3 5v6h6',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  film:'M4 3h16v18H4zM4 8h16M4 16h16M9 3v5m6-5v5M9 16v5m6-5v5',
  compare:'M3 7h17l-4-4m4 14H3l4 4',copy:'M8 8h12v13H8zM4 16V3h12'
 };
 function icon(id){
  const n=el('i','sp-icon');
  const solid=id==='play'||id==='pause';
  n.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="'+(id==='more'?4:1.8)+
   '" stroke-linecap="round" stroke-linejoin="round" fill="'+(solid?'currentColor':'none')+'"><path d="'+iconPaths[id]+'"/></svg>';
  return n
 }
 function artwork(){
  const art=el('span','sp-art');
  art.innerHTML='<svg viewBox="0 0 56 56" aria-hidden="true"><defs><linearGradient id="sp-sky" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#3e2848"/><stop offset=".52" stop-color="#eb7466"/><stop offset="1" stop-color="#ffb87e"/></linearGradient><linearGradient id="sp-sun" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffe7ae"/><stop offset="1" stop-color="#ff935c"/></linearGradient></defs><rect width="56" height="56" fill="url(#sp-sky)"/><circle cx="28" cy="25" r="14" fill="url(#sp-sun)"/><path d="M0 21 7 24 10 23 20 29 30 30 50 22 56 24V56H0Z" fill="#773e59"/><path d="M0 24 15 29 30 32 56 26V56H0Z" fill="#38243e"/><path d="M0 31 28 32 56 30M0 45 27 32M56 47 30 32" fill="none" stroke="#f78263" stroke-width=".8"/><path d="M26 53 26.7 46M27 42 27.4 39M27.6 37 28 34" stroke="#fed19f" stroke-width="1.3"/><path d="M4 7h1m4 3h1m29-4h1m5 8h1" stroke="#fff1d3"/></svg>';
  return art
 }
 function label(node,title){node.title=title;node.setAttribute('aria-label',title)}
 function btn(cls,title,child,fn){
  const node=el('button',cls);node.type='button';label(node,title);
  if(child)node.append(child);
  node.onclick=fn;return node
 }
 function range(cls,name,max,value,step){
  const node=el('input',cls);node.type='range';node.min=0;node.max=max;node.value=value;node.step=step;label(node,name);return node
 }

 function sources(){
  const tracks=[];
  for(const [role,title] of [['source','Original track'],['backing','Backing track'],['reference','Singer sample']]){
   const a=attachments.music?.[role]?.items[0];
   if(!a||!audioFile.test(a.name))continue;
   let url;
   if(a.url?.startsWith('blob:')&&a.url.startsWith('blob:'+location.origin+'/'))url=a.url;
   else if(/^job\.[\da-f]{24}$/.test(a.id))url='/media/'+a.id.slice(4);
   else if(/^[\da-f]{32}\.[a-z0-9]{2,4}$/.test(a.id))url='/asset/'+a.id;
   if(url)tracks.push({key:role+':'+url,role,url,title:a.name,detail:title,file:a.name,sourceFile:a.file})
  }
  return tracks
 }
 function song(j){
  return {key:j.id,job:j,title:safeTitle(j),file:j.file,detail:tag(j),
   url:j.status==='done'&&audioFile.test(j.file)?'/media/'+encodeURIComponent(j.id):''}
 }
 function siblings(a,b){
  if(!a?.job||!b?.job||a.key===b.key||a.job.project!==b.job.project)return false;
  const x=a.job.settings,y=b.job.settings;
  if(x.takeGroup||y.takeGroup)return x.takeGroup===y.takeGroup;
  return x.prompt===y.prompt&&x.duration===y.duration&&x.take&&y.take&&x.take!==y.take&&
   ((x.seed-x.take)>>>0)===((y.seed-y.take)>>>0)&&Math.abs(a.job.created-b.job.created)<600000
 }

 // Decode one bounded, local file at a time. Unsupported codecs and large tracks keep a plain seek bar.
 const peaks=new Map();
 let decoding=Promise.resolve();
 async function waveform(url,signal,sourceFile){
  const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  if(!Offline||signal.aborted)return;
  const cap=96*1024*1024;
  let length,data;
  if(url.startsWith('blob:')){
   // Blob URLs are permitted for playback only. Read local selections directly.
   if(!(sourceFile instanceof File)||!sourceFile.size||sourceFile.size>cap)return;
   length=sourceFile.size;
   data=await sourceFile.arrayBuffer()
  }else{
   const response=await fetch(url,{signal,credentials:'same-origin'});
   length=Number(response.headers.get('content-length'));
   if(signal.aborted||!response.ok||!Number.isSafeInteger(length)||length<=0||length>cap){await response.body?.cancel();return}
   data=await response.arrayBuffer()
  }
  if(signal.aborted||data.byteLength!==length)return;
  const pcm=await new Offline(1,1,12000).decodeAudioData(data);
  if(signal.aborted||!pcm.length)return;
  const bins=new Float32Array(Math.min(2048,pcm.length));
  let max=0;
  for(let c=0;c<pcm.numberOfChannels;c++){
   const samples=pcm.getChannelData(c);
   for(let i=0;i<bins.length;i++){
    const end=Math.floor((i+1)*pcm.length/bins.length);
    for(let n=Math.floor(i*pcm.length/bins.length);n<end;n++)bins[i]=Math.max(bins[i],Math.abs(samples[n]));
    max=Math.max(max,bins[i])
   }
  }
  if(max>0)for(let i=0;i<bins.length;i++)bins[i]/=max;
  peaks.set(url,bins);
  if(peaks.size>6)peaks.delete(peaks.keys().next().value);
  return bins
 }

 function build(container){
  const audio=el('audio'),row=el('div','sp-bar'),menu=el('dialog','sp-menu');
  audio.id='songAudio';audio.preload='metadata';audio.hidden=true;audio.volume=.8;
  row.hidden=true;row.setAttribute('role','group');row.setAttribute('aria-label','Song playback');
  const art=artwork(),title=el('strong'),detail=el('small'),ticker=el('span','sp-title');
  ticker.append(title,detail);
  const select=btn('sp-select','Choose a song',art,()=>picker(side));
  select.append(ticker,icon('down'));select.setAttribute('aria-haspopup','dialog');
  const compare=el('div','sp-compare');
  const buttons=['A','B'].map((name,i)=>btn('sp-side','Take '+name,name,()=>switchTo(i)));
  compare.append(...buttons);
  const play=btn('sp-play','Play',icon('play'),toggle);
  const track=el('div','sp-track'),seek=range('sp-seek','Seek',1,0,.01);
  const wave=el('div','sp-wave');
  wave.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const bars=document.createElementNS(svg.namespaceURI,'path'),progress=bars.cloneNode();
  svg.append(bars,progress);wave.append(svg);track.append(wave,seek);
  const times=el('span','sp-times'),elapsed=el('b','','0:00'),duration=el('span','',' / 0:00');
  times.append(elapsed,duration);
  const volume=el('div','sp-volume'),mute=btn('sp-mute','Mute',icon('volume'),toggleMute);
  const gain=range('sp-gain','Volume',100,80,1);volume.append(mute,gain);
  const quick=btn('sp-quick','Music video director',icon('film'),()=>director());
  const more=btn('sp-more','More song actions',icon('more'),actions);
  more.setAttribute('aria-haspopup','dialog');
  const status=el('div','sp-status'),message=el('span'),meter=el('progress'),statusAction=btn('sp-action','','',()=>{});
  message.setAttribute('role','status');meter.max=100;meter.setAttribute('aria-label','Song render progress');status.append(message,meter);
  row.append(select,compare,play,track,times,volume,status,statusAction,quick,more);
  // The workspace autosaves clicks and input inside #create. Listening and searching are transient.
  for(const node of [row,menu])node.addEventListener('input',e=>e.stopPropagation());
  for(const control of [select,compare,play,track,volume,more])control.addEventListener('click',e=>e.stopPropagation());
  container.replaceChildren(row,audio,menu);
  let visible=false,version=0,request=null,frame=0,slots=[null,null],side=0,items=[],current=null;
  let lastActive,loaded='',resume=0,failed=false,playing=false,loading=false,data=null;
  const lookup=key=>items.find(item=>item.key===key);
  const ready=()=>Number.isFinite(audio.duration)&&audio.duration>0&&audio.readyState>=1;
  const playable=()=>!!current?.url&&!failed;

  function draw(){
   const width=Math.round(track.clientWidth),height=32;
   wave.classList.remove('sp-samples');
   if(!data||!width)return;
   const count=Math.max(1,Math.floor(width/4)),stride=width/count;
   let d='';
   for(let i=0;i<count;i++){
    let level=0;
    const limit=Math.ceil((i+1)*data.length/count);
    for(let n=Math.floor(i*data.length/count);n<limit;n++)level=Math.max(level,data[n]);
    if(!level)continue;
    const h=Math.max(.7,level*14),x=(i+.5)*stride;
    d+='M'+x.toFixed(1)+' '+(height/2-h).toFixed(1)+'v'+(2*h).toFixed(1)
   }
   if(!d)return;
   svg.setAttribute('viewBox','0 0 '+width+' '+height);
   svg.setAttribute('preserveAspectRatio','none');
   bars.setAttribute('d',d);progress.setAttribute('d',d);wave.classList.add('sp-samples')
  }
  new ResizeObserver(draw).observe(track);

  function position(){
   const total=ready()?audio.duration:0,t=total?audio.currentTime:resume;
   seek.disabled=!total;seek.max=total||1;seek.value=total?t:0;
   elapsed.textContent=shortTime(t);duration.textContent=' / '+(total?shortTime(total):'–:––');
   const value=(total?Math.min(100,100*t/total):0).toFixed(3)+'%';
   track.style.setProperty('--sp-played',value);
   seek.setAttribute('aria-valuetext',shortTime(t)+' of '+shortTime(total))
  }
  function tick(){
   position();
   if(playing&&visible&&!audio.paused)frame=requestAnimationFrame(tick)
  }
  function transport(){
   const on=playing&&visible;
   play.replaceChildren(icon(on?'pause':'play'));label(play,on?'Pause':'Play');
   play.setAttribute('aria-pressed',String(on));
   cancelAnimationFrame(frame);tick()
  }
  function pause(){
   playing=false;audio.pause();transport()
  }
  function pauseOthers(){
   for(const node of document.querySelectorAll('#create audio,#create video,dialog[open] audio,dialog[open] video')){
    if(node!==audio&&!node.paused)node.pause()
   }
  }
  async function start(){
   if(!visible||!playable())return;
   pauseOthers();
   const ticket=version;
   playing=true;transport();
   try{await audio.play()}
   catch(err){
    if(ticket!==version||!playing)return;
    pause();if(err.name!=='AbortError')notice('Unable to play this track. Use More to open the output folder.')
   }
  }
  function toggle(){if(playing)pause();else start()}
  function toggleMute(){
   if(!audio.volume){audio.volume=.8;audio.muted=false}
   else audio.muted=!audio.muted;
   updateVolume()
  }
  function updateVolume(){
   const quiet=audio.muted||audio.volume===0;
   gain.value=quiet?0:Math.round(audio.volume*100);
   gain.style.setProperty('--sp-level',gain.value+'%');
   gain.setAttribute('aria-valuetext',gain.value+'%');
   mute.replaceChildren(icon(quiet?'mute':'volume'));label(mute,quiet?'Unmute':'Mute')
  }
  gain.oninput=()=>{audio.muted=false;audio.volume=+gain.value/100;updateVolume()};
  audio.onvolumechange=updateVolume;
  seek.oninput=()=>{if(ready()){audio.currentTime=+seek.value;position()}};
  audio.ontimeupdate=audio.onseeked=position;
  audio.onplaying=()=>{if(!visible||!playing)pause();else transport()};
  audio.onpause=()=>{if(audio.paused&&!loading&&playing)pause()};
  audio.onended=()=>{playing=false;transport()};
  document.addEventListener('play',e=>{
   if(!visible)return;
   if(e.target===audio)pauseOthers();
   else if(e.target instanceof HTMLMediaElement)pause()
  },true);
  updateVolume();

  function load(url,at=0,continuePlaying=false){
   const ticket=++version;
   request?.abort();request=null;
   playing=false;loading=!!url;failed=false;audio.pause();
   loaded=url;resume=at;data=peaks.get(url);draw();
   audio.onloadedmetadata=audio.onerror=null;
   if(!url){audio.removeAttribute('src');audio.load();transport();return}
   audio.onloadedmetadata=()=>{
    if(ticket!==version||!visible)return;
    loading=false;
    if(resume>0&&ready())audio.currentTime=Math.min(resume,Math.max(0,audio.duration-.01));
    resume=0;position();
    if(playing&&audio.paused)start();
    if(data||!ready()||audio.duration>360)return;
    const controller=request=new AbortController(),file=current?.sourceFile;
    decoding=decoding.then(()=>waveform(url,controller.signal,file)).then(bins=>{
     if(visible&&ticket===version&&bins){data=bins;draw()}
    }).catch(()=>{})
   };
   audio.onerror=()=>{
    if(ticket!==version||!visible||!audio.error)return;
    failed=true;loading=false;pause();display()
   };
   audio.src=url;playing=continuePlaying;transport()
  }

  function display(){
   const job=current?.job;
   const canPlay=playable(),working=pending(job);
   const stamp=current?.key||'';
   title.textContent=current?.title||'Song preview';
   detail.textContent=current?.detail||'Choose a track';
   label(select,(current?.title?current.title+' · ':'')+'Choose a song');
   art.style.setProperty('--sp-hue',(Math.abs(job?.settings.seed||0)%6)*19+'deg');
   for(const [i,node] of buttons.entries()){
    const item=lookup(slots[i]),letter=i?'B':'A';
    label(node,letter+(item?' · '+item.title+' · '+item.detail:' · Choose a track to compare'));
    node.setAttribute('aria-pressed',String(i===side));
    node.disabled=!item&&!items.some(t=>t.url&&t.key!==stamp)
   }
   for(const node of [compare,play,track,times,volume])node.hidden=!canPlay;
   quick.hidden=!canPlay||!job||!window.StudioDirector;
   status.hidden=canPlay;statusAction.hidden=canPlay;meter.hidden=!working;
   if(canPlay)return;
   const headings={failed:'Render failed',queued:'In queue',rendering:'Rendering',stopping:'Stopping',
    cancelled:'Render stopped',missing:'File moved'};
   const pct=Math.max(0,Math.min(100,Math.round(job?.progress||0)));
   meter.value=pct;
   const line=failed?'Audio unavailable':!current?'Generate a take or add a recording to preview it here.':
    [headings[job?.status]||'Unavailable',job?.status==='rendering'?pct+'%':'',job?.message].filter(Boolean).join(' · ');
   if(message.textContent!==line)message.textContent=line;
   message.title=line;status.classList.toggle('sp-error',failed||job?.status==='failed');
   statusAction.disabled=job?.status==='stopping';
   const action=working?'Cancel':job?'Reuse settings':'Choose audio';
   label(statusAction,action);statusAction.textContent=action;
   statusAction.hidden=!current&&!items.length;
   statusAction.onclick=working?async()=>{
    if(!pending(current?.job)||current.key!==stamp)return;
    statusAction.disabled=true;
    try{await api('cancel',{id:job.id});await refresh()}catch(e){notice(e.message)}
    finally{statusAction.disabled=current?.job?.status==='stopping'}
   }:job?()=>reuse(job):()=>picker(side)
  }

  function pair(item){
   const matches=items.filter(s=>s.url&&siblings(item,s)).sort((a,b)=>a.job.settings.take-b.job.settings.take);
   const other=matches[0];
   side=other&&item.job.settings.take>other.job.settings.take?1:0;
   slots=[null,null];slots[side]=item?.key||null;slots[1-side]=other?.key||null
  }
  function selectItem(item,compareAtSameTime=false){
   const previous=current;
   const at=compareAtSameTime?(ready()?audio.currentTime:resume):0;
   const continuing=compareAtSameTime&&playing;
   current=item;
   const url=item?.url||'';
   if(url!==loaded||previous?.key!==item?.key)load(url,at,continuing);
   display()
  }
  function switchTo(i){
   const item=lookup(slots[i]);
   if(!item?.url)return picker(i);
   if(i===side)return;
   pick(i,item,true)
  }
  function pick(i,item,compareAtSameTime){
   const other=1-i;
   if(item.key===slots[other])i=other;
   else slots[i]=item.key;
   side=i;
   selectItem(item,compareAtSameTime);
   const id=item.job?.id||null;
   lastActive=id;
   if(active!==id)choose(id)
  }
  function sync(){
   const returning=!visible;
   visible=true;row.hidden=false;
   const selected=getJob(),selection=selected?.settings?.model==='music'?selected.id:null;
   const refs=sources();
   const jobs=state.jobs.filter(j=>j.settings?.model==='music'&&!j.hiddenLibrary&&(!j.hiddenRecent||j.id===selection||slots.includes(j.id))).map(song);
   items=[...refs,...jobs];
   const chosen=lookup(selection);
   const fallback=refs.find(t=>t.role==='source')||jobs.find(t=>!t.job.hiddenRecent&&(t.url||pending(t.job)))||refs.find(t=>t.role==='backing')||null;
   const changed=lastActive!==selection;
   lastActive=selection;
   let item=lookup(slots[side]);
   if(changed||!item||(!selection&&item.job&&!returning&&refs[0]?.role==='source'&&!slots.includes(refs[0].key))){
    item=chosen||fallback;
    pair(item)
   }
   if(!lookup(slots[1-side])?.url){
    const mate=items.find(t=>t.url&&siblings(item,t));
    if(mate)pair(item);else slots[1-side]=null
   }
   if(menu.open&&current?.key!==item?.key)menu.close();
   selectItem(item)
  }
  function leave(){
   if(!visible)return;
   visible=false;row.hidden=true;
   if(menu.open)menu.close();
   load('');current=null
  }

  // The track selector only references local items. No action accepts a path from a label.
  function dialog(titleText){
   const heading=el('h2','',titleText),header=el('div','sp-heading');
   heading.id='songPlayerTitle';
   const close=btn('sp-close','Close',icon('close'),()=>menu.close());
   header.append(heading,close);
   menu.setAttribute('aria-labelledby',heading.id);menu.replaceChildren(header);
   if(!menu.open)menu.showModal()
  }
  menu.onkeydown=e=>e.stopPropagation();
  function picker(index){
   const compared=index!==side;
   dialog(compared?'Choose comparison '+(index?'B':'A'):'Choose a song');
   const search=el('input','sp-search'),list=el('div','sp-list');
   search.type='search';search.placeholder='Find a song or recording';label(search,'Find a song or recording');
   function show(){
    list.replaceChildren();
    const query=search.value.trim().toLocaleLowerCase();
    const candidates=items.filter(t=>(!compared||(t.key!==current?.key&&t.url))&&
     [t.title,t.detail,t.file].join(' ').toLocaleLowerCase().includes(query));
    for(const t of candidates){
     const b=btn('sp-choice',t.title,null,()=>{
      const latest=lookup(t.key);
      if(!latest)return notice('That track is no longer available.');
      menu.close();
      if(!compared&&latest.key!==slots[1-index])pair(latest);
      pick(compared?index:side,latest,compared)
     });
     const text=el('span'),line=[t.detail];
     if(t.job){
      if(!t.url)line.push(t.job.status);
      if(t.job.settings.seed!=null)line.push('Seed '+t.job.settings.seed);
      if(t.job.created)line.push(new Date(t.job.created).toLocaleDateString())
     }
     text.append(el('strong','',t.title),el('small','',line.join(' · ')));b.append(text);
     b.setAttribute('aria-pressed',String(t.key===slots[index]));
     if(slots.includes(t.key))b.append(el('b','',slots[0]===t.key?'A':'B'));
     list.append(b)
    }
    if(!candidates.length)list.append(el('p','sp-note',query?'No matching songs.':compared?
     'Finish another take or add an audio source to compare tracks.':'Add a recording to Music or generate your first song.'))
   }
   search.oninput=show;menu.append(search,list);show();search.focus()
  }

  function director(){
   pause();
   if(current?.url&&current.job)window.StudioDirector?.open(current.job)
  }
  function reuse(job){
   pause();
   loadPanel(job.settings)
  }
  function actions(){
   const selected=current,job=selected?.job;
   dialog('Song actions');
   if(selected){
    menu.append(el('p','sp-info',selected.title));
    if(job)menu.append(el('p','sp-note',[tag(job),job.settings.seed!=null?'Seed '+job.settings.seed:'',
      job.status!=='done'?job.message:job.file].filter(Boolean).join(' · ')))
   }
   const list=el('div','sp-actions');menu.append(list);
   function add(symbol,name,action){
    const b=btn('sp-option',name,iconPaths[symbol]?icon(symbol):glyph(symbol),async()=>{
     if(current?.key!==selected?.key){menu.close();return}
     menu.close();
     try{await action()}catch(e){notice(e.message)}
    });
    b.append(name);list.append(b)
   }
   add('music','Choose a song',()=>picker(side));
   if(current?.url)add('compare','Assign track '+(side?'A':'B'),()=>picker(1-side));
   if(job){
    add('reuse','Reuse settings',()=>reuse(job));
    if(job.settings.prompt)add('copy','Copy prompt',async()=>{
     await navigator.clipboard.writeText(job.settings.prompt);notice('Prompt copied.')
    });
    if(current.url){
     const link=el('a','sp-option');link.href=current.url;link.download=job.file;
     link.append(icon('download'),'Save '+fmt(job.file));link.onclick=()=>menu.close();list.append(link);
     add('compare','Compare takes',()=>{pause();compareTakes(job)});
     add('film','Music video director',director);
     add('montage','Make music video',()=>{pause();sendAsset(job,'montage','soundtrack')});
     add('timeline','Add to timeline',()=>{pause();switchTool('editor');StudioEditor.addJob(job)});
     add('audio','Audio & captions',()=>{pause();switchTool('narrate');StudioCreative.addJob(job,'narrate')});
     window.StudioKit?.output(job,(symbol,name,fn)=>add(symbol,name,()=>{pause();return fn()}));
     add('folder','Open folder',()=>api('folder',{id:job.id}))
    }
   }
   if(!current?.url)add('grid','View Library',()=>{pause();openView('library')})
  }
  return {sync,leave}
 }
 return {waveform:(url,signal,file)=>peaks.get(url)||waveform(url,signal,file),
  mount(container){if(!dock&&container)dock=build(container)},sync(){dock?.sync()},leave(){dock?.leave()}}
})();
