'use strict';
// Own only the Face swap work area. File imports and render jobs still use the
// shared pipeline, including the desktop's local media and Library permissions.
window.SwapStudio=(()=>{
 let settings,viewer,actions,filename,history,last;
 const swaps=()=>recentJobs().filter(j=>j.settings.model==='faces');
 function menu(title,description){
  dialog(title,description);
  const list=el('div','swapMenu');
  $('about').append(list);
  return (symbol,label,run)=>{
   const b=button(label,()=>{$('dialog').close();run()},'small');
   b.prepend(glyph(symbol));list.append(b)
  }
 }
 function showRecent(){
  const add=menu('Recent swaps','Select a swap to review it with its original.');
  if(active)add('left','Return to inputs',()=>choose(null));
  for(const j of swaps().slice(0,12)){
   const name=j.file||j.settings.assets?.source?.[0]?.name||'Swap';
   add('faces',name+(j.status==='done'?'':' · '+j.status),()=>choose(j.id))
  }
  add('grid','Open Library',()=>openView('library'))
 }
 function mount(helpers){
  viewer?.leave();
  settings=SwapSettings.mount(helpers);
  const panel=helpers.panel;
  panel.classList.add('swapPanel');
  const right=el('section','swapRight glass'),host=el('div');
  host.id='swapViewport';right.setAttribute('aria-label','Face swap preview');
  viewer=SwapViewer.mount(host);
  actions=el('div','swapActions');actions.hidden=true;last='';
  right.append(host,actions);
  paths.swapPermission='M12 2l8 3v6q0 7-8 11Q4 18 4 11V5z M8 12l3 3 5-6';
  paths.swapHistory='M3 5v6h6 M3 11a9 9 0 1 1 2 7 M12 7v5l4 2';
  const license=el('p','swapLicense','Use faces with permission. InsightFace weights are for noncommercial research unless separately licensed.');
  license.prepend(glyph('swapPermission'));
  panel.replaceChildren(settings.box,right,license);
  filename=el('span','swapFilename');
  history=button('',showRecent,'small');
  history.title='Recent swaps';history.setAttribute('aria-label',history.title);
  history.setAttribute('aria-haspopup','dialog');history.append(glyph('swapHistory'));
 }
 function activate(){
  $('swapTools').replaceChildren(filename,history);
  if(!$('go').querySelector('.swapIcon')){
   const face=glyph('faces');face.className='swapIcon';$('go').prepend(face)
  }
 }
 function showJob(job){
  const key=job?JSON.stringify([job.id,job.status,job.progress,job.message,job.file]):'';
  if(last===key)return;
  last=key;actions.replaceChildren();actions.hidden=!job;
  if(!job)return;
  const {status,message,id}=job,ext=fileExt(job).toUpperCase();
  const text=el('span','swapStatus');text.setAttribute('role','status');
  actions.append(text);
  if(status==='done'){
   text.textContent=job.file||'Swap ready';
   const save=el('a','small','Save '+ext);save.href='/media/'+id;save.download=job.file;
   save.prepend(glyph('save'));
   const send=button('Send to…',()=>outputActions(job,menu('Use this swap',job.file)),'small');
   send.setAttribute('aria-haspopup','dialog');
   actions.append(save,send)
  }else{
   text.textContent=({queued:'In queue',rendering:'Rendering · '+(job.progress||0)+'%',stopping:'Stopping…',failed:'Render failed',missing:'Moved file'})[status]||'Render stopped';
   if(message)text.textContent+=' · '+message;
   if(status!=='stopping'&&live(job)){
    actions.append(button('Cancel',async()=>{
     try{await api('cancel',{id});await refresh()}catch(e){notice(e.message)}
    },'small'))
   }else if(message){
    actions.append(button('Details',()=>dialog(text.textContent.split(' · ')[0],message),'small'))
   }
  }
  text.title=text.textContent;
  if(!live(job))actions.append(button('Use settings',reuseJob,'small'));
  const back=button('',()=>choose(null),'small');
  back.title='Return to inputs';back.setAttribute('aria-label',back.title);
  back.append(glyph('x'));actions.append(back)
 }
 function sync(job){
  if(!viewer||tool!=='faces'||view!=='create')return;
  if(job?.settings.model!=='faces')job=null;
  const input=attachments.faces.source.items[0],original=job?.settings.assets?.source?.[0];
  // Browsing an older job must never compare it with an unrelated open draft.
  let source=input;
  if(job)source=!original?.id?null:original.id===input?.id?input:{...original,url:assetURL(original.id)};
  const result=job?.status==='done'?fromJob(job):null;
  const name=source?.name||result?.name||'';
  if(filename.textContent!==name)filename.textContent=filename.title=name;
  history.hidden=!swaps().length;
  showJob(job);
  viewer.sync({source,result})
 }
 function inputsChanged(){
  if(active){active=null;recent='';prev=''}
  sync(null)
 }
 return {mount,activate,sync,inputsChanged,leave:()=>viewer?.leave(),controls:()=>settings.sync(),
  validate:()=>settings.validate(),restore:s=>settings.restore(s)}
})();
