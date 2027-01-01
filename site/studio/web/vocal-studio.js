'use strict';
// Voice shares the studio attachment, permission and queue machinery. Only
// display state lives here. Project files retain local IDs, never blob URLs.
window.VocalStudio=(()=>{
 let current;
 function iconButton(symbol,label,run){
  const b=button('',run,'vsIcon');b.title=label;b.setAttribute('aria-label',label);b.append(glyph(symbol));return b
 }
 function menu(title,description){
  dialog(title,description);
  const list=el('div','vsMenu');$('about').append(list);
  return (symbol,label,run)=>{
   const b=button(label,()=>{$('dialog').close();run()},'small');
   b.prepend(glyph(symbol));list.append(b)
  }
 }
 const takes=()=>recentJobs().filter(j=>j.settings.model==='voice');
 function history(){
  const add=menu('Recent conversions','Choose a take to compare it with its original lead.');
  if(active)add('left','Return to inputs',()=>choose(null));
  for(const j of takes().slice(0,12)){
   const name=j.file||j.settings.assets?.source?.[0]?.name||'Conversion';
   add('voice',name+(j.status==='done'?'':' · '+j.status),()=>choose(j.id))
  }
  add('grid','Open Library',()=>openView('library'))
 }
 function separate(){
  const lead=attachments.voice.source.items[0],existing=StudioCreative.save('narrate').assets.source?.[0];
  const prepare=async useLead=>{
   if(sending||StudioEditor.isImporting())return notice('Finish importing your files first.');
   try{
    const item=useLead&&lead?await saveImport(lead):existing;
    if(tool!=='voice'||view!=='create'||sending||lead!==attachments.voice.source.items[0])return;
    const draft=StudioCreative.save('narrate');
    if(draft.assets.source?.[0]?.id!==existing?.id)return notice('Your audio changed. Try again.');
    draft.operation='stems';draft.part='vocals';draft.assets.source=item?[item]:[];
    switchTool('narrate');StudioCreative.load(draft);draftChanged();
    notice('Extract vocals, then select Use as lead vocal on the finished stem.')
   }catch(e){notice(e.message)}
  };
  if(!existing||!lead||existing.id===lead.id)return prepare(!!lead);
  const add=menu('Separate vocals','Choose the song to open in Audio. The other file stays on disk.');
  add('voice','Use '+lead.name,()=>prepare(true));
  add('audio','Keep '+existing.name+' in Audio',()=>prepare(false))
 }

 function mount({panel,source,reference,backing,seed,choose:pickSinger,save,agreement,format}){
  current?.leave();
  Object.assign(paths,{
   vsSplit:'M4 5h4c4 0 4 14 8 14h4m-4-4 4 4-4 4 M4 19h4c4 0 4-14 8-14h4m-4-4 4 4-4 4',
   vsReplace:'M3 8h18l-4-4M21 16H3l4 4',
   vsBookmark:'M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1z',
   vsProfiles:'M12 21v-2a5 5 0 0 0-5-5H5a4 4 0 0 0-4 4v3 M6 3a4 4 0 1 1 0 8a4 4 0 0 1 0-8 M15 3a4 4 0 1 1 0 8 M16 14a6 6 0 0 1 6 6v1',
   vsHistory:'M3 5v6h6 M3 11a9 9 0 1 1 2 7 M12 7v5l4 2',
   vsSend:'M2 10 22 2l-8 20-3-9z M11 13 22 2',
   vsShield:'M12 2l8 3v6q0 7-8 11Q4 18 4 11V5z M8 12l3 3 5-6',
   vsAudio:'M3 10v4m4-9v14m5-17v20m5-16v12m4-9v6'
  });
  panel.classList.add('vocalStudio');
  const audio=VocalAudio.create(),assets=attachments.voice,fields=drafts.voice;
  let profiles=[],request=0,side='converted',jobKey='',lastTrack='',focusJob=null;
  const enabled=el('input');enabled.type='hidden';enabled.value='true';fields.backingEnabled=enabled;
  const name=el('span','vocalName'),recentButton=iconButton('vsHistory','Recent conversions',history);
  const pair=el('div','vsPair'),bed=el('div','vsBacking glass');
  const options=el('div','vsOptions'),dock=el('section','vsPlayer glass'),foot=el('p','vsFoot');
  dock.id='vocalPlayer';dock.setAttribute('aria-label','Vocal comparison');
  foot.append(glyph('vsShield'),'Seed-VC runs locally. Use a clear 5–10 second sample. Only the first 10 seconds are used.');
  const check=el('input');check.type='checkbox';check.id='voice-backing-on';
  const backLabel=el('label','vsBackLabel');backLabel.append(check,'Backing track');
  const emit=n=>n.dispatchEvent(new Event('input',{bubbles:true}));
  check.onchange=()=>{
   enabled.value=String(check.checked);emit(enabled);changeDraft()
  };
  function inputCard(block,role,kind,title,caption,number){
   const spec=assets[role],isSample=role==='reference',isBed=role==='backing';
   const input=block.querySelector('input[type=file]'),library=block.querySelector('.fromLibrary');
   const card=isBed?bed:el('section','vsCard glass vs-'+kind);
   const head=el('div','vsHead'),area=spec.area,empty=spec.buttonPick;
   const filled=el('div','vsFilled'),summary=el('div','vsSummary'),info=el('div','vsInfo');
   const cover=el('span','vsCover'),file=el('strong'),detail=el('span'),line=el('div','vsPreview');
   const player=audio.mount(line,{kind,label:title});
   input.setAttribute('aria-label',title);
   spec.replaceSingle=true;
   cover.setAttribute('aria-hidden','true');
   library.className='vsLink';library.replaceChildren(glyph('grid'),'Library');
   library.setAttribute('aria-label',title+' from Library');library.title=title+' from Library';
   empty.className='vsPick';
   empty.replaceChildren(glyph(isBed?'music':isSample?'voice':'vsAudio'),el('span','',isBed?'Add instrumental':isSample?'Choose a singer sample':'Choose a lead vocal'));
   if(!isBed)empty.append(el('small','',isSample?'5–10 seconds of one singer':'Drop an isolated vocal here'));
   const replace=iconButton('vsReplace','Replace '+title.toLowerCase(),()=>input.click());
   const remove=iconButton('x','Remove '+title.toLowerCase(),()=>{clearSingle(spec);redrawFiles(spec);empty.focus()});
   const captionBar=el('div','vsCaption');
   if(isBed){
    head.append(backLabel,enabled);
    filled.append(line,summary)
   }else{
    head.append(el('span','vsNumber',number),el('h2','',title));
    if(isSample){
     pickSinger.className='vsLink';pickSinger.prepend(glyph('vsProfiles'));
     save.className='vsIcon';save.title='Save singer sample';save.setAttribute('aria-label',save.title);
     save.replaceChildren(glyph('vsBookmark'));
     head.append(pickSinger);
     captionBar.append(agreement)
    }else{
     const split=button('Separate vocals',separate,'vsLink');split.prepend(glyph('vsSplit'));
     captionBar.append(el('span','','Use a vocal without instruments.'),split)
    }
    filled.append(summary,line)
   }
   info.append(file,detail);summary.append(cover,info);
   if(isSample)summary.append(save);
   summary.append(replace,remove);
   area.className='vsArea';
   area.replaceChildren(input,empty,filled);
   if(isSample){library.className='vsIcon';library.replaceChildren(glyph('grid'))}
   if(!isBed)head.append(library);
   card.append(head,area);
   if(isBed)card.append(library);else{card.append(captionBar);pair.append(card)}
   card.setAttribute('aria-label',title);
   let displayed;
   function show(){
    const item=spec.items[0];
    if(item?.id&&!item.url)item.url=assetURL(item.id);
    if(isBed){
     spec.excluded=enabled.value==='false'||!item;
     check.checked=!spec.excluded;check.disabled=!item;
     card.classList.toggle('vsMuted',!!item&&spec.excluded);
     card.title=spec.excluded&&item?'Excluded from the conversion. Check Backing track to include it.':'';
    }
    if(isSample)agreement.firstChild.disabled=!item;
    const profile=isSample&&item?.id?profiles.find(p=>p.id===item.id):null;
    const signature=item?item.name+'|'+(profile?.name||''):'';
    if(signature!==displayed){
     displayed=signature;
     filled.hidden=!item;empty.hidden=!!item;card.classList.toggle('vsLoaded',!!item);
     if(item){
      empty.removeAttribute('aria-invalid');
      file.textContent=profile?.name||item.name;file.title=item.name;
      cover.textContent=isSample?(file.textContent.trim()[0]||'♪').toUpperCase():'';
      detail.textContent=profile?'Saved singer · '+item.name:caption;
      detail.title=detail.textContent
     }
    }
    if(tool==='voice'&&view==='create'&&panel.isConnected)player.sync(isBed&&spec.excluded?null:item||null)
   }
   spec.redraw=()=>{
    if(isBed)enabled.value='true';
    if(tool==='voice'&&view==='create'&&panel.isConnected){
     changeDraft();if(isSample)refreshProfiles()
    }
   };
   return {show,empty}
  }
  const inputs=[inputCard(source,'source','lead','Lead vocal','Isolated vocal','1'),
   inputCard(reference,'reference','sample','Singer sample','Voice reference','2'),
   inputCard(backing,'backing','backing','Backing track','Instrumental · Starts at 0:00')];
  const quality=el('span','vsQuality'),formats=el('div','vsTabs');
  seed.className='vsSeed';format.hidden=true;
  formats.setAttribute('role','group');formats.setAttribute('aria-label','Export format');
  for(const o of format.options){
   const b=button(o.value.toUpperCase(),()=>{
    format.value=o.value;format.dispatchEvent(new Event('change',{bubbles:true}))
   },'vsTab');b.dataset.vocalFormat=o.value;b.title=o.textContent;formats.append(b)
  }
  options.append(seed,quality,format,formats);
  const top=el('div','vsHead'),label=el('h2'),meta=el('span','vsMeta'),tabs=el('div','vsTabs');
  const controls=el('div','vsControls'),playerHost=el('div','vsTransport'),out=audio.mount(playerHost,{kind:'output',label:'Comparison'});
  const actions=el('div','vsActions'),exit=iconButton('x','Return to inputs',()=>choose(null));
  const configure=iconButton('reset','Use conversion settings',reuseJob);
  const send=iconButton('vsSend','Send converted audio',()=>{
   outputActions(focusJob,menu('Use this conversion',focusJob.file))
  });
  const download=el('a','vsIcon');download.append(glyph('save'));
  const cancel=button('Cancel',async()=>{
   const id=focusJob.id;
   try{await api('cancel',{id});await refresh()}catch(e){notice(e.message)}
  },'vsLink');
  const details=button('Details',()=>dialog('Conversion details',focusJob.message),'vsLink');
  const emptyState=el('p','vsHint','Convert your lead to compare both versions at the same point.');
  const infoBar=el('div','vsReport');infoBar.setAttribute('role','status');
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Compare vocals');
  for(const value of ['original','converted']){
   const b=button(value==='original'?'Original':'Converted',()=>{side=value;sync(focusJob)},'vsTab');
   b.dataset.vocalSide=value;tabs.append(b)
  }
  actions.append(cancel,details,configure,download,send,exit);
  top.append(label,meta,tabs);controls.append(playerHost,actions);
  dock.append(top,infoBar,emptyState,controls);
  panel.replaceChildren(pair,bed,options,dock,foot);

  function changeDraft(){
   active=null;prev='';recent='';sync(null)
  }
  function validate(){
   for(const [i,role] of ['source','reference'].entries()){
    if(!assets[role].items.length){
     inputs[i].empty.setAttribute('aria-invalid','true');inputs[i].empty.focus();
     throw Error(i?'Select a singer sample.':'Choose a lead vocal first.')
    }
   }
   assets.backing.excluded=enabled.value==='false'||!assets.backing.items.length
  }
  function restore(s){
   enabled.value=String(s.backingEnabled!==false&&s.backingEnabled!=='false');
   agreement.firstChild.checked=false;
   if(!format.value)format.value='mp3';
   settings()
  }
  function settings(){
   for(const b of formats.children)b.setAttribute('aria-pressed',String(b.dataset.vocalFormat===format.value));
   const detail=({mp3:'320 kbps',wav:'16-bit PCM',flac:'Lossless'})[format.value];
   quality.textContent='44.1 kHz stereo · '+detail
  }
  function sync(job){
   if(tool!=='voice'||view!=='create'||!panel.isConnected)return;
   if(job?.settings.model!=='voice')job=null;
   focusJob=job;
   for(const input of inputs)input.show();
   const lead=assets.source.items[0],saved=job?.settings.assets?.source?.[0];
   // A Library take might belong to another song. Compare only with the
   // matching asset, even when the user is preparing a different draft.
   const original=!job?lead:!saved?.id?null:saved.id===lead?.id?lead:{...saved,url:assetURL(saved.id)};
   const converted=job?.status==='done'&&job.file?fromJob(job):null;
   const key=(job?.id||'')+'|'+!!converted;
   if(jobKey!==key){jobKey=key;side=converted?'converted':'original';lastTrack=''}
   const selected=converted&&side==='converted'?converted:original;
   const canCompare=!!original&&!!converted,working=job&&live(job);
   const filename=(original?.name||converted?.name||'').replace(/\.[^.]+$/,'');
   if(name.textContent!==filename)name.textContent=name.title=filename;
   recentButton.hidden=!takes().length;
   tabs.hidden=!canCompare;
   for(const b of tabs.children)b.setAttribute('aria-pressed',String(side===b.dataset.vocalSide));
   playerHost.style.setProperty('--va-color',side==='converted'?'var(--vsLilac)':'var(--accent)');
   const url=selected?.url||'';
   out.sync(selected||null,!!(canCompare&&lastTrack&&url!==lastTrack));
   lastTrack=url;
   controls.hidden=!job&&!original;playerHost.hidden=!selected;
   emptyState.hidden=!!job||!!original;actions.hidden=!job;
   send.hidden=download.hidden=!converted;
   if(converted){
    download.href=converted.url;download.download=converted.name;
    download.title='Save '+fileExt(job).toUpperCase();download.setAttribute('aria-label',download.title)
   }
   configure.hidden=!job||!!working;
   cancel.hidden=!working||job.status==='stopping';
   details.hidden=!job||!!working||!!converted||!job.message;
   const mixed=job?.settings.assets?.backing?.length;
   label.textContent=canCompare?'Compare takes':converted?'Converted take':original?'Original vocal':'Compare takes';
   const caption=converted?(side==='converted'?(mixed?'With backing':'Vocals only')+' · '+converted.name:'Isolated lead · '+original.name):
    original?original.name:'';
   meta.textContent=meta.title=caption;meta.hidden=!caption;
   infoBar.hidden=!job||!!converted;
   if(job&&!converted){
    const status=({rendering:'Converting · '+(job.progress||0)+'%',queued:'In queue',stopping:'Stopping…',failed:'Conversion failed',missing:'Moved file'})[job.status]||'Conversion stopped';
    const next=status+(job.message?' · '+job.message:'');
    if(next!==infoBar.textContent)infoBar.textContent=infoBar.title=next
   }
  }
  async function refreshProfiles(){
   const ticket=++request;
   if(!assets.reference.items[0]?.id)return;
   try{
    const list=await StudioKit.profiles();
    if(request!==ticket||!panel.isConnected||!Array.isArray(list))return;
    profiles=list;inputs[1].show()
   }catch{} // A missing profile list never prevents file-based conversion.
  }
  function activate(){
   $('vocalTools').replaceChildren(name,recentButton);
   if(!$('go').querySelector('.vocalIcon')){
    const mark=glyph('vsAudio');mark.className='vocalIcon';$('go').prepend(mark)
   }
   refreshProfiles()
  }
  function leave(){
   request++;audio.leave();lastTrack=''
  }
  current={activate,validate,sync,restore,leave,settings,refreshProfiles}
 }
 document.addEventListener('voiceprofileschange',()=>{if(tool==='voice')current?.refreshProfiles()});
 return {mount,activate:()=>current.activate(),controls:()=>current.settings(),sync:j=>current?.sync(j),
  validate:()=>current.validate(),restore:s=>current.restore(s),leave:()=>current?.leave()}
})();
