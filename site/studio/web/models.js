'use strict';
window.StudioModels = (() => {
 let modal, modelState, timer, serial=0;
 const chosen=new Set();
 const get=id=>modal.querySelector('#mm-'+id);
 const bytes=n=>n==null?'Unavailable':n>=1e9?(n/1e9).toFixed(2)+' GB':n>=1e6?(n/1e6).toFixed(1)+' MB':n>0?Math.ceil(n/1000)+' KB':'0 MB';
 function build() {
  modal=document.createElement('dialog');
  modal.id='modelManager';
  modal.setAttribute('aria-labelledby','mm-title');
  modal.innerHTML=`
   <div class="mm-top row">
    <div><h2 id="mm-title">Model settings</h2><p>Local models and optional cloud assistants</p></div>
    <button type="button" class="small" id="mm-cloud">Cloud API keys</button>
    <button type="button" class="round" aria-label="Close model settings" id="mm-close">${icon('x')}</button>
   </div>
   <div class="mm-content" id="mm-content">
    <section class="mm-location">
      <div class="row"><label for="mm-folder">Model folder</label><span id="mm-free"></span></div>
      <div class="row"><input id="mm-folder" placeholder="Full path to a local folder" spellcheck="false" autocomplete="off">
        <button class="small" id="mm-pick">${icon('folder')} Browse</button></div>
      <div class="row mm-scan-row">
        <button type="button" class="small" id="mm-scan" disabled>Scan models folder</button>
        <span id="mm-scan-tip">Find compatible models in this folder and its subfolders.</span>
        <button class="mm-link" id="mm-reset">Use default</button></div>
      <details id="mm-scan-results" hidden><summary>Scan results</summary><div></div></details>
    </section>
    <div id="mm-filters" role="group" aria-label="Filter models"></div>
    <div id="mm-list"></div>
    <p class="mm-footnote">Use models and media you have permission to use. Install checks the versions bundled with this app. Required software is added to the app folder and can take additional space.</p>
   </div>
   <div class="mm-bottom">
    <div id="mm-status" role="status" aria-live="polite"></div>
    <progress id="mm-progress" max="100" hidden></progress>
    <div class="row mm-actions">
      <div><strong id="mm-count"></strong><p id="mm-size"></p></div>
      <div class="mm-buttons">
       <button class="small" id="mm-save">Save settings</button>
       <button class="primary" id="mm-install">Install / update</button>
       <button class="small" id="mm-cancel" hidden>Cancel download</button>
      </div>
    </div>
   </div>`;
  document.body.append(modal);
  get('cloud').onclick=()=>window.StudioCloud.settings();
  get('close').onclick=()=>modal.close();
  get('pick').onclick=async()=>{
   try {
    const path=await window.pickModelFolder(get('folder').value);
    if(path){get('folder').value=path;request('inspect')}
   } catch(error){message(error.message,true)}
  };
  get('folder').onchange=()=>request('inspect');
  get('folder').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();get('folder').blur()}};
  get('reset').onclick=()=>{get('folder').value=modelState.default;request('inspect')};
  get('install').onclick=()=>request('install');
  get('save').onclick=()=>request('save');
  get('scan').onclick=()=>{
   if(!modelState||modelState.busy)return;
   if(get('folder').value!==(modelState.savedFolder||modelState.folder))return message('Save the new folder before scanning.',true);
   request('scan');
  };
  get('cancel').onclick=()=>request('cancel');
  modal.addEventListener('close',()=>{clearTimeout(timer);serial++});
 }
 function message(text='',error=false){
  get('status').textContent=text;
  get('status').classList.toggle('mm-error',error);
 }
 function makeList(){
  const list=get('list'),filters=get('filters');
  list.replaceChildren();filters.replaceChildren();
  for(const name of new Set(['All',...modelState.packs.map(p=>p.group)])){
   const b=el('button','',name);
   b.setAttribute('aria-pressed',name==='All');
   b.onclick=()=>{
    for(const other of filters.children)other.setAttribute('aria-pressed',other===b);
    for(const item of list.children)item.hidden=name!=='All'&&item.dataset.group!==name;
   };
   filters.append(b);
  }
  for(const p of modelState.packs){
   const card=el('article','mm-model'),choice=el('label','mm-choice'),check=el('input'),body=el('div'),side=el('div','mm-side');
   card.dataset.group=p.group;
   check.type='checkbox';check.value=p.id;
   check.setAttribute('aria-label',p.name);
   check.onchange=()=>{
    if(check.checked)chosen.add(p.id);else chosen.delete(p.id);
    update();
   };
   body.append(el('strong','',p.name),el('p','',p.description));
   if(p.note)body.append(el('p','mm-note',p.note));
   if(p.restriction)body.append(el('p','mm-blocked',p.restriction));
   side.append(el('span','',bytes(p.size)),el('small'));
   choice.append(check,body,side);
   const tools=el('div','mm-file-actions');
   const remove=el('button','mm-uninstall','Uninstall');
   remove.setAttribute('aria-label','Uninstall '+p.name);
   remove.onclick=()=>{
    if(get('folder').value!==modelState.folder){request('inspect');return}
    const pack=modelState.packs.find(x=>x.id===p.id);
    if(pack&&!modelState.busy)review(pack);
   };
   tools.append(remove);
   tools.append(el('span'));
   card.append(choice,tools);list.append(card);
  }
 }
 function review(pack){
  const preview=pack.removal,folder=modelState.folder;
  if(!preview)return;
  const pane=el('dialog','mm-preview'),title=el('h2','','Uninstall '+pack.name);
  title.id='mm-preview-title';
  pane.setAttribute('aria-labelledby',title.id);
  pane.append(title);
  const list=el('ul'),cancel=el('button','small','Cancel');
  const submit=el('button','small mm-danger','Uninstall permanently');
  const error=el('p','mm-error');
  error.setAttribute('role','alert');
  const data={id:pack.id,folder};
  let check;
  const count=preview.files.length;
  pane.append(el('p','',bytes(preview.size)+' · '+count+' file'+(count===1?'':'s')+
    ' will be verified again, then permanently deleted from this folder.'));
  pane.append(el('code','mm-path',folder));
  for(const name of preview.files)list.append(el('li','',name));
  pane.append(list,el('p','','Projects, software, shared weights and files in other folders stay in place.'));
  if(preview.previous){
   const line=el('label','mm-attest');
   check=el('input');check.type='checkbox';
   line.append(check,el('span','','An earlier version verified these files but did not record who copied them. I confirm they are app copies I want to delete.'));
   pane.append(line);
   submit.disabled=true;
   check.onchange=()=>{submit.disabled=!check.checked};
  }
  data.confirmed=true;data.receipt=preview.receipt;
  const buttons=el('div','mm-review-actions');
  buttons.append(cancel,submit);
  pane.append(error,buttons);
  cancel.onclick=()=>pane.close();
  submit.onclick=()=>{
   if(submit.disabled)return;
   data.reviewPrevious=!!check?.checked;
   pane.close();
   request('uninstall',data);
  };
  pane.onclose=()=>pane.remove();
  document.body.append(pane);pane.showModal();
  cancel.focus();
 }
 function scanResults(s){
  const report=get('scan-results'),summary=s.transfer.summary;
  report.hidden=s.transfer.action!=='scan'||!summary;
  if(report.hidden){report.open=false;return}
  const content=report.querySelector('div');content.replaceChildren();
  const packs=new Map(s.packs.map(p=>[p.id,p.name]));
  const groups={added:'Added',existing:'Already verified',incomplete:'Missing files',conflicts:'Existing files differ',
   noSpace:'Not enough space',needsSetup:'Select Install / update to finish setup'};
  for(const [key,title] of Object.entries(groups)){
   const names=(summary[key]||[]).map(id=>packs.get(id)).filter(Boolean);
   if(!names.length)continue;
   const row=el('p');
   row.append(el('strong','',title+' · '),document.createTextNode(names.join(', ')));
   content.append(row);
  }
  if(!content.children.length)content.append(el('p','','No matching catalog files found.'));
  content.append(el('p','','Only exact catalog files are accepted. Original files stay in place.'));
  report.querySelector('summary').textContent='Scan results · '+(summary.added?.length||0)+' added · '+(summary.existing?.length||0)+' already verified';
 }
 function update(){
  const s=modelState,all=new Set(chosen);
  for(const p of s.packs)if(chosen.has(p.id))for(const dep of p.requires)all.add(dep);
  let size=0;
  s.packs.forEach((p,i)=>{
   const item=get('list').children[i],input=item.querySelector('input'),badge=item.querySelector('small');
   const include=all.has(p.id),required=s.packs.some(k=>chosen.has(k.id)&&k.requires.includes(p.id));
   if(include)size+=p.remaining;
   input.checked=include;input.disabled=!!(s.busy||p.restriction||required);
   item.classList.toggle('mm-selected',include);
   item.classList.toggle('mm-installed',p.installed);
   item.title=p.location;
   const remove=item.querySelector('.mm-uninstall'),note=item.querySelector('.mm-file-actions span');
   remove.disabled=s.busy;
   remove.hidden=!p.removal;
   note.textContent=!p.removal&&(p.installed||p.verified||p.repair)?
    (p.location!==s.folder?'Stored in '+p.location:p.protection||''):'';
   note.title=note.textContent;
   note.parentElement.hidden=remove.hidden&&!note.textContent;
   badge.textContent=p.restriction?'Unavailable':p.updateAvailable?'Update ready':required?'Required':p.installed?(p.verified?'Verified':'Installed'):p.repair?'Check files':!p.remaining?'Needs setup':'';
  });
  const unsaved=!!s.savedFolder&&s.folder!==s.savedFolder;
  get('scan').disabled=!!s.busy||unsaved;
  get('scan-tip').textContent=unsaved?'Save settings to scan this folder.':'Verify models in all subfolders. Copy missing pack files into place.';
  scanResults(s);
  get('free').textContent=s.free==null?'Drive unavailable':bytes(s.free)+' free';
  get('count').textContent=all.size?all.size+' model'+(all.size===1?'':'s')+' selected':'No models selected';
  get('size').textContent=all.size?(size?bytes(size)+' of model files':'Check installed files'):'Select a pack to install';
  for(const id of ['save','pick','reset','folder'])get(id).disabled=s.busy;
  get('install').hidden=get('save').hidden=s.busy;
  get('install').disabled=!all.size;
  get('cancel').hidden=get('progress').hidden=!s.busy;
  get('cancel').textContent=s.transfer.action==='scan'?'Cancel scan':s.transfer.action==='uninstall'?'Cancel uninstall':'Cancel download';
  get('cancel').disabled=!!(s.transfer.action&&s.transfer.progress>=98);
  get('progress').value=s.transfer.progress||0;
  if(!s.busy&&!s.transfer.message&&s.free!=null&&size>s.free)message('The selected files may not fit. Check the model folder or select fewer packs.',true);
  else message(s.transfer.message,s.transfer.status==='error');
 }
 async function request(action,data={}){
  const stamp=++serial;
  clearTimeout(timer);
  const folder=get('folder').value;
  try {
   if(['install','save','scan','uninstall'].includes(action)) {
    get('scan').disabled=get('install').disabled=get('save').disabled=true;
    for(const button of get('list').querySelectorAll('button'))button.disabled=true;
    message('Checking the selected folder…');
   }
   const next=await api('models', action?{action,folder,ids:[...chosen],...data}:undefined);
   if(stamp!==serial||!modal.open)return;
   const first=!modelState,finished=modelState?.busy&&!next.busy;
   if(first||action==='save'||action==='install'){
    chosen.clear();
    for(const id of next.selected)if(next.packs.some(p=>p.id===id&&!p.restriction))chosen.add(id);
   }
   if((finished||action==='scan')&&next.transfer.status==='done'){
    if(next.transfer.action==='scan')for(const id of next.transfer.summary?.added||[])chosen.add(id);
    if(next.transfer.action==='uninstall')chosen.delete(next.transfer.pack);
   }
   modelState=next;
   if(first||action||next.busy||finished)get('folder').value=next.folder;
   if(first)makeList();
   if(action==='inspect')modelState.transfer={};
   update();
   if(finished&&next.transfer.action==='scan'&&next.transfer.summary)get('scan-results').open=true;
   if(next.busy)timer=setTimeout(()=>request(),700);
  }catch(error){
   if(stamp!==serial)return;
   if(modelState)update();
   message(error.message,true);
   if(modelState?.busy)timer=setTimeout(()=>request(),1800);
  }
 }
 function open(){
  if(!modal)build();
  if(modal.open)return;
  modelState=null;get('scan').disabled=true;get('scan-results').hidden=true;
  chosen.clear();
  get('content').scrollTo(0,0);
  get('list').replaceChildren();get('filters').replaceChildren();
  get('pick').hidden=typeof window.pickModelFolder!=='function';
  get('install').disabled=get('save').disabled=get('folder').disabled=get('reset').disabled=get('pick').disabled=true;
  get('count').textContent=get('size').textContent='';
  get('progress').hidden=get('cancel').hidden=true;
  message('Checking installed models…');
  modal.showModal();
  request();
 }
 return {open,refreshCatalog:()=>{if(modal?.open)request()}};
})();
