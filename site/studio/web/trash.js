'use strict';
(()=>{
 const key=item=>item.kind+':'+item.id;
 const group=item=>item.kind==='project'?'Project':'Library';
 const bytes=n=>{
  const size=Number.isFinite(n)&&n>0?n:0;
  const unit=Math.min(4,Math.floor(Math.log(Math.max(size,1))/Math.log(1024)));
  return (size/1024**unit).toLocaleString(undefined,{maximumFractionDigits:unit?1:0})+' '+['B','KB','MB','GB','TB'][unit];
 };
 const total=rows=>rows.reduce((sum,r)=>sum+r.bytes,0);
 const fileCount=rows=>rows.reduce((sum,r)=>sum+r.files,0);
 const label=(n,singular,plural=singular+'s')=>n+' '+(n===1?singular:plural);
 const eligible=(item,purge)=>purge?item.canPurge===true:item.canRestore===true;

 // Reading live tool references must never upload imports or trigger an autosave.
 function inUse(){
  const ids=new Map();
  const add=(id,reason)=>{
   const match=typeof id==='string'&&/^(?:job\.)?([a-f0-9]{24})$/.exec(id);
   if(match&&!ids.has(match[1]))ids.set(match[1],reason)
  };
  add(active,'Open in the current preview.');
  add(reuse,'Used as the starting frame in Video.');
  if(frame&&storedFrame?.src===frame)add(storedFrame.asset?.id,'Used as the starting frame in Video.');
  for(const id of StudioEditor.referencedMedia())add(id,'Used in the timeline or its undo history.');
  for(const name of ['image','narrate']){
   const draft=StudioCreative.save(name);
   for(const rows of Object.values(draft.assets||{}))for(const asset of rows)add(asset.id,'Used in '+labels[name]+'.')
  }
  for(const [tool,panel] of Object.entries(attachments))for(const spec of Object.values(panel))
   for(const asset of spec.items)add(asset.id,'Used in '+(labels[tool]||'an open tool')+'.');
  for(const id of window.StudioDirector?.referencedMedia?.()||[])add(id,'Used in the music video director.');
  for(const id of window.assistantMedia?.()||[])add(id,'Used in an assistant chat or an active sequence.');
  return ids
 }
 function checkReady(){
  if(restoring||sending||projectsBusy||StudioEditor.isImporting())
   throw Error('Finish loading or saving your workspace before deleting files.')
 }
 function node(tag,id,cls,text){
  const n=el(tag,cls,text);n.id='trash'+id;return n
 }
 function iconButton(icon,label,fn,cls='round'){
  const b=button('',fn,cls);
  b.title=label;b.setAttribute('aria-label',label);b.append(glyph(icon));return b
 }
 function reviewed(item){return {kind:item.kind,id:item.id,receipt:item.receipt}}
 function open(){
  if($('trashDialog')||document.querySelector('dialog[open]:not(#workDialog)'))return;
  const fromProjects=workMode==='projects'&&$('workDialog').open;
  if($('workDialog').open&&!fromProjects)return;
  $('toast').hidden=true;
  const dialog=node('dialog','Dialog','trashDialog'),head=el('header','trashHead');
  dialog.setAttribute('aria-labelledby','trashTitle');
  let items=[],visible=[],loading=false,changed=false,filter='all';
  const selected=new Set();
  const title=node('h2','Title','','Trash'),summary=node('span','Summary');
  const heading=el('div'),badge=el('div','trashBadge');
  heading.append(title,summary);badge.append(glyph('projectTrash'));
  const close=iconButton('x','Close Trash',()=>dialog.close());
  const reload=button('Refresh',()=>load(),'small');
  reload.prepend(glyph('restoreRecent'));
  head.append(badge,heading,reload,close);
  const tabs=el('div','trashTabs'),tools=el('div','trashTools');
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Filter Trash');
  for(const [id,text] of [['all','All'],['library','Library'],['project','Projects']]){
   const tab=button(text,()=>{filter=id;selected.clear();draw()},'');
   tab.dataset.filter=id;
   tabs.append(tab)
  }
  const input=node('input','Query');
  input.type='search';input.placeholder='Search Trash';input.setAttribute('aria-label',input.placeholder);
  input.oninput=()=>{selected.clear();draw()};
  const search=el('div','search');search.append(glyph('search'),input);
  tools.append(tabs,search);
  const warning=node('p','Warning','trashWarning'),bar=el('div','trashListHead');
  const selectAll=node('input','SelectAll'),caption=el('span'),storage=node('span','Space');
  selectAll.type='checkbox';selectAll.setAttribute('aria-label','Select all visible items');
  selectAll.onchange=()=>{
   selected.clear();
   if(selectAll.checked)for(const item of visible)if(item.canRestore||item.canPurge)selected.add(key(item));
   draw()
  };
  const selectLabel=el('label');selectLabel.append(selectAll,caption);
  bar.append(selectLabel,storage);
  const list=node('ul','List');list.setAttribute('aria-label','Trash items');
  const status=node('p','Status');status.setAttribute('role','status');
  const foot=el('footer','trashFoot'),note=node('div','Note');
  const restore=button('Restore all',()=>review(scope(),false),'small');
  const purge=button('Empty Trash',()=>review(scope(),true),'small trashDanger');
  restore.id='trashRestore';purge.id='trashPurge';
  foot.append(note,restore,purge);
  dialog.append(head,tools,warning,bar,list,status,foot);
  dialog.onclose=()=>{
   dialog.remove();
   if(changed&&fromProjects&&workMode==='projects'&&$('workDialog').open){
    const draft=$('workBody').querySelector('.projectName')?.value||'';
    safeWork(async()=>{await projectsView(undefined,draft);$('projectsTrash')?.focus()})
   }
  };
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onpaste=e=>e.stopPropagation();
  dialog.ondrop=e=>{e.stopPropagation();e.preventDefault()};
  function scope(){return selected.size?visible.filter(r=>selected.has(key(r))):visible}
  function actions(){
   const rows=scope(),removable=rows.filter(r=>r.canPurge);
   const n=visible.filter(r=>r.canRestore||r.canPurge).length;
   selectAll.checked=n>0&&selected.size===n;
   selectAll.indeterminate=selected.size>0&&selected.size<n;
   selectAll.disabled=loading||!n;
   caption.textContent=selected.size?selected.size+' selected':libraryCount(visible.length);
   storage.textContent=bytes(total(rows));
   const filtered=filter!=='all'||input.value.trim();
   restore.textContent=selected.size?'Restore selected':filtered?'Restore results':'Restore all';
   purge.textContent=selected.size?'Delete selected':filtered?'Delete results':'Empty Trash';
   restore.disabled=loading||!rows.some(r=>r.canRestore);
   purge.disabled=loading||!removable.length;
   const protectedCount=rows.length-removable.length;
   note.textContent=rows.length?bytes(total(removable))+' can be deleted'+
    (protectedCount?' · '+protectedCount+' protected':''):'';
  }
  function entry(item){
   const row=el('li','trashItem');
   row.dataset.kind=item.kind;row.dataset.id=item.id;
   const check=el('input');check.type='checkbox';check.checked=selected.has(key(item));
   check.disabled=!item.canRestore&&!item.canPurge;
   check.setAttribute('aria-label','Select '+item.name);
   check.onchange=()=>{
    if(check.checked)selected.add(key(item));else selected.delete(key(item));
    row.classList.toggle('picked',check.checked);actions()
   };
   row.classList.toggle('picked',check.checked);
   const desc=el('div','trashDesc'),meta=el('div','trashMeta');
   const tag=el('span','trashKind',group(item));
   meta.append(tag,el('span','',item.removedAt?new Date(item.removedAt).toLocaleDateString():'Removal date unknown'));
   const name=el('strong','',item.name);name.title=item.name;
   desc.append(meta,name,el('small','',item.detail));
   if(item.reason||!item.canPurge){
    const reason=el('p','trashReason',item.reason||'This item is protected.');
    desc.append(reason)
   }
   const size=el('div','trashSize',bytes(item.bytes));
   size.append(el('small','',label(item.files,'file')));
   const buttons=el('div','trashRowActions');
   const back=button('Restore',()=>review([item],false),'small trashReturn');
   back.setAttribute('aria-label','Restore '+item.name);back.disabled=!item.canRestore;
   const del=iconButton('projectTrash','Delete '+item.name+' from disk',()=>review([item],true),'small trashDelete');
   del.disabled=!item.canPurge;
   if(del.disabled)del.title=item.reason||'This item is protected.';
   if(back.disabled)back.title=item.reason||'Restore unavailable.';
   buttons.append(back,del);
   row.append(check,desc,size,buttons);return row
  }
  function draw(){
   const q=input.value.trim().toLocaleLowerCase();
   visible=items.filter(r=>(filter==='all'||r.kind===filter)&&(r.name+' '+r.detail).toLocaleLowerCase().includes(q));
   for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.dataset.filter===filter));
   list.replaceChildren(...visible.map(entry));
   if(!visible.length){
    const empty=el('li','trashEmpty');
    empty.append(glyph(items.length?'search':'projectTrash'),el('strong','',items.length?'No matches':'Trash is empty'),
     el('span','',items.length?'Try another search or filter.':'Removed Library items and projects appear here.'));
    list.append(empty)
   }
   actions()
  }
  async function load(message='',failed=false){
   if(loading)return;
   loading=reload.disabled=true;selected.clear();items=[];visible=[];
   list.replaceChildren();tools.inert=true;actions();
   warning.textContent='';summary.textContent='Checking files…';status.textContent='';
   try{
    const sources=inUse();
    const data=await api('trash',{action:'list',protected:[...sources.keys()]});
    if(!dialog.open)return;
    if(!Array.isArray(data.items))throw Error('Trash is unavailable. Check the local app version.');
    items=data.items;
    for(const item of items){
     if(item.kind==='library'&&sources.has(item.id)){
      item.canPurge=false;
      item.reason=sources.get(item.id)
     }
    }
    summary.textContent=libraryCount(items.length)+' · '+bytes(total(items))+' on disk';
    warning.textContent=data.warning||'';
    status.classList.toggle('error',failed);status.textContent=message;
    draw()
   }catch(err){
    status.classList.add('error');status.textContent=err.message;
    summary.textContent='Could not load Trash'
   }finally{
    loading=reload.disabled=tools.inert=false;actions()
   }
  }
  function review(scope,purge){
   const rows=scope.filter(r=>eligible(r,purge));
   if(!rows.length||loading||$('trashReview'))return;
   const confirm=node('dialog','Review','trashReview');
   confirm.setAttribute('aria-labelledby','trashReviewTitle');
   confirm.setAttribute('aria-describedby','trashImpact');
   const count=libraryCount(rows.length),n=scope.length-rows.length;
   const title=node('h2','ReviewTitle','',purge?'Delete '+count+' from disk?':'Restore '+count+'?');
   const files=fileCount(rows);
   const deletion=files?'Permanently delete the listed records and '+label(files,'file')+' ('+bytes(total(rows))+').':
    'Permanently delete the listed records. No associated files were found.';
   const impact=node('p','Impact','',purge?deletion+' This cannot be undone.':
    'Return the listed items to Projects or Library. Your current workspace stays open.');
   confirm.append(title,impact);
   const contents=el('ul','trashReviewList');
   for(const item of rows){
    const row=el('li');
    row.append(el('strong','',item.name),el('small','',group(item)+' · '+bytes(item.bytes)+' · '+item.detail));
    contents.append(row)
   }
   confirm.append(contents);
   if(purge){
    const kinds=[];
    if(rows.some(r=>r.kind==='project'))kinds.push('project drafts and saved versions');
    if(rows.some(r=>r.kind==='library'&&r.files))kinds.push('outputs and their app-managed files');
    if(kinds.length)confirm.append(el('p','','This removes '+kinds.join(' plus ')+'. Original imports stay on disk.'));
   }
   if(n)confirm.append(el('p','trashWarning',libraryCount(n)+' excluded from this action.'+
    (purge?' Media in use stays protected. Review Trash again after removing the projects or jobs that use it.':'')));
   const cancel=button('Cancel',()=>confirm.close(),'small');
   const yes=button(purge?'Delete from disk':'Restore',async()=>{
    yes.disabled=cancel.disabled=true;
    try{
     if(purge)checkReady();
     const protectedIds=[...inUse().keys()];
     if(purge&&rows.some(r=>r.kind==='library'&&protectedIds.includes(r.id)))
      throw Error('An open draft now uses this item. Review Trash again.');
     const result=await api('trash',{action:purge?'purge':'restore',items:rows.map(reviewed),confirmed:true,protected:protectedIds});
     if(!result.ok)throw Error('The selection changed. Review Trash again.');
     changed=true;
     await refresh();
     confirm.close();
     await load(result.warning||libraryCount(result.changed)+(purge?' permanently deleted.':' restored.'),!!result.warning);
    }catch(error){
     confirm.close();
     await load(error.message,true)
    }
   },purge?'small trashConfirm trashPermanent':'small trashConfirm');
   const actions=el('div','trashReviewActions');actions.append(cancel,yes);confirm.append(actions);
   confirm.onkeydown=e=>e.stopPropagation();
   confirm.oncancel=e=>{if(yes.disabled)e.preventDefault()};
   confirm.onclose=()=>{confirm.remove();if(dialog.open)close.focus({preventScroll:true})};
   document.body.append(confirm);confirm.showModal();cancel.focus()
  }
  document.body.append(dialog);dialog.showModal();close.focus();load()
 }
 window.openTrash=open;
 $('libraryTrash').onclick=open;
})();
