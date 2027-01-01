'use strict';
// Decorate the standard file controls. Uploads, Library, drop validation, project
// persistence and object URL ownership remain in the shared attachment helpers.
window.SwapSettings=(()=>{
 function thumbnail(line,item,compact){
  if(line.dataset.ssReady)return;
  line.dataset.ssReady='true';
  if(!item.url&&item.id)item.url=assetURL(item.id);
  const preview=line.querySelector('.fileTitle'),ext=item.name.split('.').pop().toUpperCase();
  const video=fileTypes.video.split(',').includes('.'+ext.toLowerCase());
  const pic=el('div','ssPicture'),info=el('div','ssInfo'),meta=el('small','',ext);
  const fallback=glyph(video?'film':'upload');
  preview.setAttribute('aria-label','Preview '+item.name);
  info.append(el('span','',item.name),meta);info.hidden=compact;
  preview.replaceChildren(pic,info);pic.append(fallback);
  if(!item.url)return;
  const media=el(video?'video':'img');
  media.draggable=false;
  media.onerror=()=>media.remove();
  if(video){
   media.muted=true;media.playsInline=true;media.preload='metadata';
   function updateInfo(){
    const seconds=Math.floor(media.duration);
    const stamp=Number.isFinite(seconds)?Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'';
    meta.textContent=[media.videoHeight?media.videoHeight+'p':'',stamp,ext].filter(Boolean).join(' · ')
   }
   media.ondurationchange=updateInfo;
   media.onloadedmetadata=()=>{
    updateInfo();
    // Seek to a visible frame on browsers that otherwise show an empty poster.
    if(media.duration>0)media.currentTime=Math.min(.08,media.duration/2)
   };
   media.onloadeddata=()=>fallback.hidden=true
  }else{
   media.alt='';media.onload=()=>{
    fallback.hidden=true;
    meta.textContent=media.naturalWidth+' × '+media.naturalHeight+' · '+ext
   }
  }
  media.src=item.url;pic.append(media)
 }

 function mount({attach,select,field}){
  const box=el('section','swapSettings glass'),f=drafts.faces,a=attachments.faces;
  box.setAttribute('aria-label','Face swap settings');
  const group=el('input');group.id='faces-groupShot';group.type='hidden';group.value='false';f.groupShot=group;
  const changed=node=>node.dispatchEvent(new Event('input',{bubbles:true}));
  function slot(role,title,step,limit=1){
   const block=attach(role,title,'visual',limit,role!=='match'),spec=a[role];
   block.classList.add('ssAsset','ss-'+role);
   const head=block.querySelector('.row'),label=head.querySelector('label');
   const library=head.querySelector('.fromLibrary'),file=block.querySelector('input[type=file]');
   label.textContent=title;
   head.className='ssHeader';
   if(step)head.prepend(el('span','ssNumber',step));
   library.replaceChildren(glyph('grid'),'Library');
   library.title=title+' from Library';library.setAttribute('aria-label',library.title);
   file.setAttribute('aria-label',title);
   spec.buttonPick.setAttribute('aria-label','Add '+title.toLowerCase()+' from computer');
   const prompt=el('span','',{source:'Choose photo or video',match:'Add solo photo or clip',reference:'Add face photos or clips'}[role]);
   spec.buttonPick.replaceChildren(glyph('upload'),prompt);
   const hint=el('p','ssHelp'),count=el('span','ssCount');
   if(role==='reference'){
    count.setAttribute('aria-live','polite');
    hint.append(count,el('span','','Use one person across all photos or clips.'))
   }else if(role==='match'){
    hint.textContent='Add a solo photo or clip of the person in the original.'
   }
   if(role!=='source')block.append(hint);
   function refresh(){
    const n=spec.items.length,full=n>=limit;
    library.hidden=full;
    if(full)label.removeAttribute('for');else label.htmlFor=file.id;
    if(n)spec.buttonPick.removeAttribute('aria-invalid');
    const ready=block.classList.contains('ssLoaded');
    if(ready!==!!n){
     block.classList.toggle('ssLoaded',!!n);
     if(role==='reference'){
      spec.buttonPick.replaceChildren(...(n?[el('span','ssPlus','+')]:[glyph('upload'),prompt]));
      spec.buttonPick.title=n?'Add another photo or video':'Add a photo or video'
     }
    }
    if(role==='reference'){
     const summary=n?n+' of 12 references':'1–12 references';
     if(count.textContent!==summary)count.textContent=summary
    }
    if(role==='source'){
     const next=n?(fileTypes.video.split(',').includes('.'+spec.items[0].name.split('.').pop().toLowerCase())?'Original clip':'Original photo'):title;
     if(label.textContent!==next)label.textContent=next
    }
    for(const [i,item] of spec.items.entries()){
     const line=spec.list.children[i];
     if(line)thumbnail(line,item,role==='reference')
    }
   }
   return {block,refresh}
  }
  const source=slot('source','Original photo or video','1');
  const reference=slot('reference','New face','2',12);
  const match=slot('match','Who should change?');
  match.block.id='faces-match-area';
  const toggle=button('Group shot',()=>{
   if(group.value==='true'&&a.match.items.length){
    a.match.list.querySelector('.move:last-child')?.focus();
    return notice('Remove the solo reference before turning off Group shot.')
   }
   group.value=group.value==='true'?'false':'true';sync();changed(group);controls();
   if(group.value==='true')match.block.scrollIntoView({block:'nearest'})
  },'ssToggle');
  toggle.setAttribute('role','switch');toggle.setAttribute('aria-controls',match.block.id);
  toggle.title='Identify the original person in a group photo or video';
  toggle.prepend(glyph('faces'));toggle.append(el('span','ssTrack'));
  const original=el('div','ssOriginal');
  original.append(source.block,group,toggle,match.block);
  const finish=el('div','ssFinish'),choices=el('div','ssChoices');
  const detail=select('detail','Detail','normal',{normal:'Standard',fine:'Fine'});
  detail.className='ssDetail';
  detail.querySelector('.select').hidden=true;
  const detailLabel=detail.querySelector('label');
  detailLabel.removeAttribute('for');detailLabel.id='faces-detail-title';
  choices.setAttribute('role','group');choices.setAttribute('aria-labelledby',detailLabel.id);
  for(const option of f.detail.options){
   const b=button(option.textContent,()=>{f.detail.value=option.value;sync();changed(f.detail)},'ssChoice');
   b.dataset.detail=option.value;
   b.title=option.value==='fine'?'Extra detail on close-ups. Takes longer.':'Standard processing';
   choices.append(b)
  }
  detail.append(choices);
  const strength=field('strength','Face blend','input','1'),value=el('output','ssValue');
  strength.className='ssStrength';
  const range=f.strength;
  range.type='range';range.min='0.6';range.max='1';range.step='0.1';range.value='1';
  value.setAttribute('for',range.id);
  strength.insertBefore(value,range);range.addEventListener('input',blend);
  function blend(){
   const pct=Math.round(+range.value*100)+'%';
   if(value.value!==pct){value.value=pct;range.setAttribute('aria-valuetext',pct)}
  }
  finish.append(detail,strength);
  box.append(original,reference.block,finish);

  function sync(){
   if(a.match.items.length)group.value='true';
   const enabled=group.value==='true';
   toggle.setAttribute('aria-checked',String(enabled));match.block.hidden=!enabled;
   a.match.required=enabled;
   for(const entry of [source,match,reference])entry.refresh();
   for(const b of choices.children)b.setAttribute('aria-pressed',String(b.dataset.detail===f.detail.value));
   blend()
  }
  function validate(){
   sync();
   for(const [role,message] of [
    ['source','Add the original photo or video.'],
    ['match','Add a solo reference of the original person, or turn off Group shot.'],
    ['reference','Add a photo or clip of the new face.']
   ]){
    const spec=a[role];
    if(spec.required&&!spec.items.length){
     spec.buttonPick.setAttribute('aria-invalid','true');spec.buttonPick.focus();
     throw Error(message)
    }
   }
  }
  function restore(s){
   group.value=String(!!a.match.items.length||s?.groupShot===true||s?.groupShot==='true');
   if(!f.detail.value)f.detail.value='normal';
   sync()
  }
  sync();
  return {box,sync,validate,restore}
 }
 return {mount}
})();
