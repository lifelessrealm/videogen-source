'use strict';
const workspaceIcons={
 projectTrash:'M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7M14 10v7',
 restoreRecent:'M4 4v6h6 M4 10a8 8 0 1 1 .7 6',
 projects:'M3 7V5q0-2 2-2h5l2 3h7q2 0 2 2v1 M3 9h18v9q0 2-2 2H5q-2 0-2-2z M9 14h6',
 gear:'M9 4l1-2h4l1 2 2 1 2-.2 2 3.5L19.5 10v4l1.5 1.7-2 3.5-2-.2-2 1-1 2h-4l-1-2-2-1-2 .2-2-3.5L4.5 14v-4L3 8.3l2-3.5 2 .2z M15.3 12a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 0 1 6.6 0',
 queue:'M4 6h16M4 12h9M4 18h7M16 13l5 3.5-5 3.5z',
 minimize:'M5 12h14',maximize:'M5 5h14v14H5z',restore:'M8 5h11v11M5 8h11v11H5z',
 timeline:'M3 6h18v5H3zM3 15h6v4H3zM15 15h6v4h-6zM12 2v20',
 image:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2z M3 17l5-5 4 4 4-5 5 6M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
 audio:'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
 board:'M3 5h18v14H3z M9 5v14 M15 5v14',
 reference:'M3 20a7 7 0 0 1 14 0 M6 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0 M19 3v6 M16 6h6 M20 12v3 M18.5 13.5h3'
};
function initWorkspace(){
 document.body.dataset.tool='video';
 $('kitLaunch').onclick=()=>window.StudioKit.open();
 $('enhanceKit').onclick=()=>window.StudioKit.open('enhance');
 $('projects').onclick=()=>safeWork(projectsView);
 $('queue').onclick=()=>queueView();
 $('board').onclick=()=>storyboard();
 $('cast').onclick=()=>safeWork(castView);
 $('closeWork').onclick=()=>$('workDialog').close();
 $('workDialog').onclose=()=>{workMode='';$('workBody').replaceChildren()};
 document.addEventListener('timelinechange',draftChanged);
 $('create').addEventListener('input',draftChanged);
 $('create').addEventListener('click',e=>{if(e.target.closest('button'))draftChanged()});
 document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
   e.preventDefault();
   if(document.querySelector('dialog[open]')||$('projects').closest('[inert]'))return;
   if(!currentProject)return safeWork(projectsView);
   safeWork(async()=>{await saveProject('snapshot');notice('Project version saved.')});
  }
  if(e.metaKey&&e.key==='Enter'&&e.target===$('prompt'))submit();
 });
 if(window.pywebview?.api?.controls)activateDesktop();
 else window.addEventListener('pywebviewready',activateDesktop,{once:true});
}
async function activateDesktop(){
 const command=action=>window.pywebview.api.controls(token,action);
 const platform=await command('desktop');
 if(!platform)return;
 document.documentElement.dataset.desktop=platform;
 window.pickModelFolder=()=>window.pywebview.api.folder(token);
 $('chrome').hidden=false;$('quit').hidden=true;
 $('minimize').onclick=()=>command('minimize');
 let mode='',timer,request=0;
 const sync=async(action='mode')=>{
  const id=++request;
  const state=await command(action);
  if(id!==request||!state||mode===state)return;
  mode=state;
  const full=state==='fullscreen',max=full||state==='maximized';
  const set=(button,symbol,label,shortcut='')=>{
   button.replaceChildren(glyph(symbol));button.title=label+shortcut;button.setAttribute('aria-label',label)
  };
  set($('maximize'),max?'restore':'maximize',max?'Restore':'Maximize');
  set($('fullscreenApp'),full?'shrink':'expand',full?'Exit full screen':'Full screen',platform==='darwin'?' (⌃⌘F)':' (F11)');
  $('fullscreenApp').setAttribute('aria-pressed',String(full));
  document.documentElement.classList.toggle('maximized',max);
  document.documentElement.classList.toggle('full-window',full);
 };
 const refreshMode=()=>{clearTimeout(timer);timer=setTimeout(()=>sync(),140)};
 window.addEventListener('resize',refreshMode);
 window.addEventListener('focus',refreshMode);
 $('maximize').onclick=()=>sync('toggle');
 $('fullscreenApp').onclick=()=>sync('fullscreen');
 window.addEventListener('keydown',e=>{
  if(document.fullscreenElement)return;
  if(e.key==='F11'||(e.key==='Escape'&&mode==='fullscreen'&&!document.querySelector('dialog[open]'))){
   e.preventDefault();if(!e.repeat)sync('fullscreen')
  }
 });
 $('closeApp').onclick=()=>safeWork(async()=>{await saveBeforeClose();await command('close')});
 document.querySelector('.top').ondblclick=e=>{if(e.target.classList.contains('pywebview-drag-region'))$('maximize').click()};
 if(platform==='win32'){
  $('windowEdges').hidden=false;
  for(const edge of ['n','s','e','w','ne','nw','se','sw']){
   const area=el('div',edge);
   area.onpointerdown=e=>{if(e.button===0){e.preventDefault();command(edge)}};
   $('windowEdges').append(area)
  }
 }
 await sync();
}

let workMode='',queueStamp='',currentProject=null,restoring=false,saveTimer,pendingSave=Promise.resolve();
let boardData={script:'',shots:[]},storedFrame=null;
function workDialog(title,mode){
 workMode=mode;$('workTitle').textContent=title;
 $('workStatus').textContent='';$('workBody').replaceChildren();
 if(!$('workDialog').open)$('workDialog').showModal();
 return $('workBody')
}
function workMsg(s){$('workStatus').textContent=s}
async function safeWork(fn){
 try{return await fn()}catch(e){if($('workDialog').open)workMsg(e.message);else notice(e.message)}
}
function actionBtn(text,fn,cls='small'){
 return button(text,()=>safeWork(fn),cls)
}
function line(...children){const row=el('div','row workLine');row.append(...children);return row}
function fieldNode(t,placeholder,value=''){
 const c=el(t);c.value=value;c.placeholder=placeholder;c.setAttribute('aria-label',placeholder);return c
}
function groupTitle(name,detail){
 const n=el('div','stack');n.append(el('strong','',name),el('small','',detail));return n
}
function updateWorkspace(){
 const liveJobs=state.jobs.filter(live);
 const badge=$('queue').querySelector('b');badge.hidden=!liveJobs.length&&!state.paused;
 badge.textContent=state.paused?'Ⅱ':liveJobs.length;
 $('modelSettings').classList.toggle('installing',!!state.installing);
 if(workMode==='queue'&&queueStamp!==JSON.stringify([state.paused,state.jobs]))queueView();
}
function reviewRemoval(jobs,clear=false){
 const current=jobs.find(j=>live(j)&&j.status!=='queued');
 const dialog=el('dialog','queueReview');
 const title=el('h2','',clear?'Clear render queue?':current?'Stop and remove render?':'Remove from queue?');
 title.id='queue-review-title';dialog.setAttribute('aria-labelledby',title.id);
 const stop=el('input');stop.type='checkbox';stop.checked=!clear;
 const description=clear?'Remove waiting jobs and retry entries.':'Remove this job and its retry entry.';
 const details=el('p','tip',description+' Saved videos, project files and models stay on disk.');
 dialog.append(title,details);
 if(!clear)dialog.append(el('strong','queueName',jobs[0].settings.prompt||jobs[0].file));
 if(clear&&current){
  const label=el('label','queueOption');label.append(stop,document.createTextNode('Also stop and remove the current render'));dialog.append(label)
 }
 const cancel=button('Keep queue',()=>dialog.close(),'small');
 const yes=button('Remove',async()=>{
  yes.disabled=true;
  try{
   const request=clear?{action:'clear',ids:jobs.map(j=>j.id)}:{action:'remove',id:jobs[0].id};
   const result=await api('queue',{...request,confirmed:true,stopId:stop.checked?current?.id:null});
   dialog.close();await refresh();
   if(workMode==='queue'){queueView();workMsg(result.stopping?'Stopping the active job…':result.removed?'Queue updated.':'The queue changed. Review the current jobs.')}
  }catch(e){details.textContent=e.message;yes.disabled=false}
 },'primary');
 function label(){
  yes.disabled=!!(clear&&current&&jobs.length===1&&!stop.checked);
  yes.textContent=clear?(current&&stop.checked?'Stop and clear':'Clear queue'):current?'Stop and remove':'Remove job'
 }
 stop.onchange=label;label();
 dialog.append(line(cancel,yes));document.body.append(dialog);
 dialog.onclose=()=>dialog.remove();dialog.showModal();cancel.focus()
}
function queueView(){
 queueStamp=JSON.stringify([state.paused,state.jobs]);
 const body=workDialog('Render queue','queue');
 const queued=state.jobs.filter(j=>j.status==='queued').reverse().sort((a,b)=>Number(!!b.first)-Number(!!a.first));
 const running=state.jobs.filter(j=>live(j)&&j.status!=='queued');
 const resumable=state.jobs.filter(j=>!j.hiddenLibrary&&['failed','cancelled'].includes(j.status));
 const run=async(action,id)=>{await api('queue',{action,id});await refresh();queueView()};
 body.append(line(groupTitle(state.paused?'Paused':running.length?'Rendering':'Ready',queued.length+' waiting · '+resumable.length+' available to retry'),
 actionBtn(state.paused?'Resume':'Pause',()=>run(state.paused?'resume':'pause'))));
 const entries=[...running,...queued,...resumable];
 if(entries.length){
  const clear=actionBtn('Clear queue',()=>reviewRemoval(entries,true));clear.id='queueClear';
  body.firstElementChild.append(clear)
 }
 body.append(el('p','tip','Completed shots are kept for interrupted linked videos. Other unfinished operations restart from the beginning.'));
 for(const j of [...running,...queued,...resumable]){
  const s=j.settings;
  const title=groupTitle(s.prompt||labels[s.model],(labels[s.model]||s.model)+' · '+(j.first?'Up next':j.message||j.status));
  const row=line(title);
  if(!live(j))row.append(actionBtn('Retry',()=>run('retry',j.id)));
  else{
   if(j.status==='queued'&&j!==queued[0])row.append(actionBtn('Run next',()=>run('first',j.id)));
   if(j.status!=='stopping')row.append(actionBtn('Cancel',async()=>{await api('cancel',{id:j.id});await refresh()}));
  }
  if(j.status==='rendering'){
   const meter=el('progress');meter.max=100;meter.value=j.progress;title.append(meter);
   if(j.progress>3&&j.started){
    const mins=Math.ceil((Date.now()-j.started)*(100-j.progress)/j.progress/60000);
    title.append(el('small','',mins>0?'About '+mins+' min left':'Finishing…'))
   }
  }
  if(!j.removeAfterStop){
   const remove=actionBtn('Remove',()=>reviewRemoval([j]),'small queueRemove');
   remove.title='Remove from queue';row.append(remove)
  }
  body.append(row)
 }
 if(!queued.length&&!running.length&&!resumable.length)body.append(el('p','tip','Your queue is empty. Send a render from any tool to track it here.'))
}
async function saveImport(a){
 if(a.id)return {id:a.id,name:a.name};
 if(!a.file)throw Error('Reselect '+a.name);
 const r=await fetch('/api/upload?name='+encodeURIComponent(a.name),{method:'POST',headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:a.file});
 const data=await r.json();if(!r.ok)throw Error(data.error||'Could not import the file.');
 a.id=data.id;return {id:a.id,name:a.name}
}
function assetURL(id){return id.startsWith('job.')?'/media/'+id.slice(4):'/asset/'+id}
async function snapshot(){
 const video={...VideoTuning.read(),model:model(),ratio,reuse,audio:$('audio').checked};
 for(const key of ['quality','duration','prompt','seed','steps','negative','exportSize','shots'])video[key]=$(key).value;
 if(frame){
  if(storedFrame?.src!==frame){
   const src=frame,comma=src.indexOf(',');
   const blob=new Blob([Uint8Array.from(atob(src.slice(comma+1)),c=>c.charCodeAt(0))],{type:src.slice(5,src.indexOf(';'))});
   const name='start.'+({ 'image/png':'png','image/webp':'webp' }[blob.type]||'jpg');
   storedFrame={src,asset:await saveImport({file:blob,name})}
  }
  video.asset=storedFrame.asset
 }
 const panels={};
 for(const [k,fields] of Object.entries(drafts)){
  const s=panels[k]={model:k,assets:{}};
  for(const [key,c] of Object.entries(fields))s[key]=c.value;
  for(const [role,spec] of Object.entries(attachments[k])){
   s.assets[role]=[];
   for(const a of spec.items)s.assets[role].push(await saveImport(a))
  }
 }
 return {version:1,tool,video,panels,board:boardData,director:window.StudioDirector?.save(),editor:StudioEditor.save(),image:StudioCreative.save('image'),narrate:StudioCreative.save('narrate')}
}
let deletingProject='',projectsBusy=false;
function saveProject(action='save',name=currentProject?.name){
 clearTimeout(saveTimer);
 const id=action==='create'?null:currentProject?.id;
 if(id&&id===deletingProject)return pendingSave;
 const task=async()=>{
  if(!id&&action!=='create')return;
  const next=await api('projects',{action,id,name,draft:await snapshot()});
  if(action==='create'||currentProject?.id===id)setProject(next.project)
 };
 pendingSave=pendingSave.catch(()=>{}).then(task);
 return pendingSave
}
function setProject(record){
 if(currentProject?.id!==record?.id)clearTimeout(saveTimer);
 currentProject=record;window.projectId=record?.id;
 $('projects').querySelector('span').textContent=record?.name||'Projects';
 $('projects').title=record?'Projects · '+record.name+' · Autosave on':'Manage projects'
}
function draftChanged(){
 if(!currentProject||restoring||currentProject.id===deletingProject)return;
 const id=currentProject.id;
 clearTimeout(saveTimer);
 saveTimer=setTimeout(()=>{if(currentProject?.id===id)safeWork(()=>saveProject())},950)
}
async function saveBeforeClose(){
 if(currentProject)await saveProject();
 else await pendingSave.catch(()=>{})
}
async function restoreProject(id,version){
 if(sending)throw Error('Finish the current import first.');
 await saveBeforeClose();
 const {project,draft}=await api('projects',{action:'get',id,version});
 restoring=true;
 try{
  const v=draft.video;
  let src='';
  if(v.asset){
   const r=await fetch(assetURL(v.asset.id));if(!r.ok)throw Error('The starting frame is missing.');
   src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;r.blob().then(b=>reader.readAsDataURL(b),reject)});
   storedFrame={src,asset:v.asset}
  }
  switchTool('video',false);
  $('model').value=v.model;changeModel();ratio=v.ratio;
  for(const key of ['quality','duration','prompt','seed','steps','negative','exportSize','shots'])$(key).value=v[key]??'';
  VideoTuning.load(v);$('audio').checked=v.audio;
  setFrame(src||(v.reuse?'/frame/'+v.reuse:''),'Saved starting frame',v.reuse);
  boardData=draft.board||{script:'',shots:[]};
  for(const k of Object.keys(toolPanels)){
   for(const spec of Object.values(attachments[k]))for(const a of spec.items)if(a.file)URL.revokeObjectURL(a.url);
   delete toolPanels[k];delete drafts[k];delete attachments[k]
  }
  for(const [k,s] of Object.entries(draft.panels)){
   buildPanel(k);
   for(const [key,c] of Object.entries(drafts[k]))if(s[key]!=null)c.value=s[key];
   for(const [key,assets] of Object.entries(s.assets)){
    const spec=attachments[k][key];if(!spec)continue;spec.items=assets.map(a=>({...a,url:assetURL(a.id)}));redrawFiles(spec)
   }
  }
  if(draft.panels.voice)VocalStudio.restore(draft.panels.voice);
  if(draft.panels.faces)SwapStudio.restore(draft.panels.faces);
  if(draft.panels.music)window.StudioMusic?.restore?.(draft.panels.music);
  window.StudioDirector?.load(draft.director);
  StudioEditor.load(draft.editor);
  for(const k of ['image','narrate'])if(draft[k])await StudioCreative.load(draft[k]);
  switchTool(draft.tool||'video');
  setProject(project);$('workDialog').close();
  if(draft.tool==='montage'&&draft.director?.active===true)await openDirectorWorkspace();
  notice(version?'Restored a saved version.':'Opened '+project.name);
 }finally{restoring=false}
 if(version)await saveProject()
}
async function projectAction(fn){
 if(projectsBusy)return;
 projectsBusy=true;
 try{return await fn()}finally{projectsBusy=false}
}
function reviewProjects(records,clear=false){
 if(projectsBusy||!records.length||document.querySelector('.projectReview[open]'))return;
 const ids=records.map(r=>r.id);
 const openId=ids.includes(currentProject?.id)?currentProject.id:'';
 const dialog=el('dialog','projectReview');
 const title=el('h2','',clear?'Clear projects?':'Delete project?');
 title.id='project-review-title';dialog.setAttribute('aria-labelledby',title.id);
 const impact=el('p','tip',clear?'Move the listed projects and all their versions to Trash. You can restore them later.':
  'Move this project and all its versions to Trash. You can restore it later.');
 impact.id='project-impact';dialog.setAttribute('aria-describedby',impact.id);
 const list=el('ul','projectReviewList');
 for(const rec of records){
  const item=el('li'),n=rec.versions.length;
  item.append(el('strong','',rec.name),el('small','',(rec.id===openId?'Open · ':'')+n+(n===1?' version':' versions')));
  list.append(item)
 }
 dialog.append(title,impact,list,el('p','tip','Your Library, imported media, shared profiles and render queue stay unchanged.'));
 if(openId)dialog.append(el('p','projectDetached','Your current draft will stay open with autosave off. Use Save as new to keep working in a project.'));
 const error=el('p','projectError');error.setAttribute('role','alert');
 const cancel=button('Cancel',()=>dialog.close(),'small');
 const yes=button(clear?'Clear projects':'Delete project',()=>projectAction(async()=>{
  yes.disabled=cancel.disabled=true;error.textContent='';
  try{
   if((ids.includes(currentProject?.id)?currentProject.id:'')!==openId)
    throw Error('The open project changed. Cancel and review the list again.');
   if(openId){
    // Drain existing writes and keep later autosaves out of the deletion request.
    const lastSave=saveBeforeClose();
    deletingProject=openId;
    await lastSave;
    if(currentProject?.id!==openId)throw Error('The open project changed. Cancel and review the list again.');
   }
   const result=await api('projects',{action:clear?'clear':'delete',ids,confirmed:true});
   if(!result.ok||!Array.isArray(result.projects))throw Error('Could not verify the change. Reopen Projects to check the list.');
   const detach=openId&&currentProject?.id===openId&&!result.projects.some(p=>p.id===openId);
   if(detach)setProject(null);
   dialog.close();
   if(workMode==='projects'&&$('workDialog').open){
    const typed=$('workBody').querySelector('input')?.value||'';
    await projectsView(result.projects,typed);
    const summary=result.removed?result.removed+(result.removed===1?' project moved':' projects moved')+' to Trash.':'The reviewed projects are already gone.';
    workMsg(summary+(detach?' Current draft kept. Autosave is off.':''));
    if(detach)$('workBody').querySelector('input')?.focus()
   }
  }catch(e){error.textContent=e.message}
  finally{
   yes.disabled=cancel.disabled=false;
   deletingProject='';
   if(openId&&currentProject?.id===openId)draftChanged()
  }
 }),'small projectConfirm');
 dialog.oncancel=e=>{if(yes.disabled)e.preventDefault()};
 dialog.onclose=()=>dialog.remove();
 dialog.append(error,line(cancel,yes));document.body.append(dialog);dialog.showModal();cancel.focus()
}
async function projectsView(records,typed=''){
 if(directorWorkspaceOpen())window.StudioDirector.pause();
 const body=workDialog('Projects','projects');
 const name=fieldNode('input','Name your current workspace',typed);
 name.className='projectName';
 name.maxLength=80;
 const create=actionBtn('Save as new',()=>projectAction(async()=>{
  if(!name.value.trim())return workMsg('Choose a project name.');
  create.disabled=true;
  try{await saveBeforeClose();await saveProject('create',name.value.trim());if(name.isConnected)await projectsView()}finally{create.disabled=false}
 }));
 body.append(line(name,create),el('p','tip','Named projects autosave your tools, imported files, storyboard and timeline. Save a version before making a major edit.'));
 if(currentProject){
  body.append(line(groupTitle(currentProject.name,'Autosave on'),actionBtn('Save version',()=>projectAction(async()=>{
   await saveProject('snapshot');if(name.isConnected)await projectsView()
  }))));
 }
 window.StudioSystem?.projectTools(body);
 const rows=records??(await api('projects',{action:'list'})).projects;
 if(workMode!=='projects'||!name.isConnected)return;
 const trash=actionBtn('Trash',()=>{if(!projectsBusy)window.openTrash()});
 trash.id='projectsTrash';trash.setAttribute('aria-haspopup','dialog');trash.prepend(glyph('projectTrash'));
 const header=line(el('strong','',rows.length+(rows.length===1?' saved project':' saved projects')),trash);
 header.classList.add('projectListHead');body.append(header);
 if(!rows.length){
  body.append(el('p','tip projectEmpty','No saved projects. Name this workspace to start autosaving.'));
  return
 }
 const clear=actionBtn('Clear projects',()=>reviewProjects(rows,true));
 clear.id='projectsClear';header.append(clear);
 for(const rec of rows){
  const card=el('div','workItem projectItem');
  card.dataset.project=rec.id;
  const open=actionBtn('Open',()=>projectAction(()=>restoreProject(rec.id)));
  const remove=actionBtn('',()=>reviewProjects([rec]),'small projectDelete');
  remove.title='Delete project';remove.setAttribute('aria-label','Delete project '+rec.name);remove.append(glyph('projectTrash'));
  const row=line(groupTitle(rec.name,new Date(rec.updated).toLocaleString()),open,remove);
  if(rec.versions.length){
   const list=el('select');list.setAttribute('aria-label','Project version');
   list.add(new Option('Latest',''));
   for(const v of rec.versions)list.add(new Option(new Date(v).toLocaleString(),v));
   open.onclick=()=>safeWork(()=>projectAction(()=>restoreProject(rec.id,list.value?+list.value:undefined)));
   row.insertBefore(list,open)
  }
  card.append(row);
  window.StudioSystem?.exportButton(row,rec);
  const jobs=state.jobs.filter(j=>j.project===rec.id);
  if(jobs.length){
   const items=el('div','projectMedia');
   for(const j of jobs){const item=actionBtn(j.settings.prompt||j.file,()=>{$('workDialog').close();cardForProject(j)});items.append(item)}
   card.append(items)
  }
  body.append(card);
 }
}
function cardForProject(j){card(j).click()}


function storyboard(){
 const body=workDialog('Storyboard','storyboard');
 const script=fieldNode('textarea','Paste your script or write one idea per line…',boardData.script||$('prompt').value);
 script.maxLength=6000;script.rows=4;
 script.oninput=()=>{boardData.script=script.value;draftChanged()};
 const planners={qwen:'Qwen 2.5 · 0.5B',qwen15:'Qwen 2.5 · 1.5B',qwen4:'Qwen 3 · 4B',qwen7:'Qwen 2.5 · 7B'};
 const planner=el('select');
 planner.setAttribute('aria-label','Local storyboard model');
 for(const [id,name] of Object.entries(planners))planner.add(new Option(name+(state.available[id]?'':' · Install'),id));
 planner.value=Object.hasOwn(planners,boardData.planner)?boardData.planner:
  Object.keys(planners).find(id=>state.available[id])||'qwen';
 const local=actionBtn('',()=>plan(true));
 const updatePlanner=()=>{local.textContent=state.available[planner.value]?'Plan locally':'Choose models'};
 planner.onchange=()=>{boardData.planner=planner.value;updatePlanner();draftChanged()};
 updatePlanner();
 const shots=el('div','shotList');
 const draw=()=>{
  shots.replaceChildren();
  boardData.shots.forEach((shot,i)=>{
   const box=el('div','shot');
   const camera=fieldNode('input','Camera movement',shot.camera);camera.maxLength=100;
   const text=fieldNode('textarea','Action and setting',shot.text);text.maxLength=1000;
   text.oninput=()=>{shot.text=text.value;draftChanged()};
   camera.oninput=()=>{shot.camera=camera.value;draftChanged()};
   const move=n=>{const [s]=boardData.shots.splice(i,1);boardData.shots.splice(i+n,0,s);draw();draftChanged()};
   const up=actionBtn('↑',()=>move(-1)),down=actionBtn('↓',()=>move(1));
   up.disabled=!i;down.disabled=i===boardData.shots.length-1;
   up.setAttribute('aria-label','Move shot earlier');down.setAttribute('aria-label','Move shot later');
   box.append(line(el('strong','',String(i+1).padStart(2,'0')),camera,up,down,actionBtn('Remove',()=>{boardData.shots.splice(i,1);draftChanged();draw()})),text);
   shots.append(box)
  });
  apply.disabled=!boardData.shots.length;
  apply.textContent='Use '+boardData.shots.length+' shot'+(boardData.shots.length===1?'':'s')+' in Video'
 };
 const plan=async ai=>{
  if(ai&&!state.available[planner.value]){$('workDialog').close();return StudioModels.open()}
  if(local.disabled)return;
  const draft=boardData,text=script.value,previous=JSON.stringify(draft.shots);
  draft.script=text;draft.planner=planner.value;
  workMsg(ai?'Planning shots on this computer. Larger models can take several minutes.':'');
  local.disabled=planner.disabled=true;
  try{
   const result=await api('plan',{script:text,ai,planner:planner.value});
   if(boardData!==draft||!script.isConnected)return;
   if(script.value!==text||JSON.stringify(draft.shots)!==previous)return workMsg('Your storyboard changed while planning. Kept your edits.')
   draft.shots=result.shots;draw();draftChanged();workMsg((result.backend?'Planned on '+result.backend+'. ':'')+'Adjust each shot below before sending it to Video.')
  }finally{local.disabled=planner.disabled=false;updatePlanner()}
 };
 const apply=actionBtn('Use shots',()=>{
  const lines=boardData.shots.map(s=>[s.camera,s.text].filter(Boolean).join('. ').replace(/\s+/g,' ').trim());
  if(!lines.length||lines.some(v=>!v)||lines.join('\n').length>15000)throw Error('Complete each shot and keep directions under 15,000 characters.');
  const n=lines.length,d=n*5;
  if(n===1){$('prompt').value=lines[0];$('shots').value='';$('duration').value='5'}
  else{
   if(!$('prompt').value.trim())$('prompt').value='A continuous cinematic sequence. Keep the subjects and visual style consistent.';
   if(![...$('duration').options].some(o=>+o.value===d))$('duration').add(new Option(d+' sec · Linked',d));
   $('duration').value=d;
   $('shots').value=lines.join('\n')
  }
  controls();draftChanged();$('workDialog').close();notice('Storyboard applied. Review the prompt and linked shots before generating.')
 },'primary');
 body.append(script,line(el('strong','','Local model'),planner,local),
  line(actionBtn('Split script',()=>plan(false)),
  actionBtn('Cloud planner',()=>window.StudioCloud.plan(script.value,shots=>{boardData.script=script.value;boardData.shots=shots;draw();draftChanged();workMsg('Review the shots below.')})),
 actionBtn('Add shot',()=>{if(boardData.shots.length>=60)throw Error('Up to 60 shots.');boardData.shots.push({camera:'',text:''});draw();draftChanged()})),
  el('p','tip','Each shot runs for five seconds. Split script uses sentence boundaries and needs no model. Local models prefer the GPU when enough memory is free.'),shots,apply);
 draw()
}
async function castView(){
 const body=workDialog('Characters','cast');
 const {items}=await api('projects',{action:'profiles',kind:'character'});
 const name=fieldNode('input','Character name'),description=fieldNode('textarea','Appearance, outfit, lighting and style…');
 const pick=fieldNode('input','Optional starting image');pick.type='file';pick.accept='image/png,image/jpeg,image/webp';
 name.maxLength=60;description.maxLength=1000;
 const save=()=>api('projects',{action:'profiles',kind:'character',items});
 const add=actionBtn('Save character',async()=>{
  if(!name.value.trim()||!description.value.trim())throw Error('Give the character a name and description.');
  const file=pick.files[0];
  if(file&&file.size>20971520)throw Error('Use a picture under 20 MB.');
  add.disabled=true;
  try{
   const asset=file?await saveImport({name:file.name,file}):null;
   items.unshift({name:name.value.trim(),description:description.value.trim(),asset});
   await save();await castView()
  }finally{add.disabled=false}
 },'primary');
 body.append(el('p','tip','Use a reference you have permission to use. Applying it replaces the starting image and adds the same description to each prompt. Results can still vary.'),name,description,pick,add);
 for(const c of items){
  const row=line(groupTitle(c.name,c.description),actionBtn('Apply',async()=>{
   const prompt=[c.description,$('prompt').value].filter(Boolean).join('\n');
   if(prompt.length>2400)throw Error('Shorten the current prompt first.');
   if(c.asset){
    const r=await fetch(assetURL(c.asset.id));if(!r.ok)throw Error('Select the original picture again.');
    const blob=await r.blob();imageFile(new File([blob],c.asset.name,{type:blob.type}))
   }
   $('prompt').value=prompt;controls();draftChanged();$('workDialog').close()
  }),actionBtn('Remove',async()=>{items.splice(items.indexOf(c),1);await save();await castView()}));
  if(c.asset){const image=el('img');image.alt='';image.src=assetURL(c.asset.id);row.prepend(image)}
  body.append(row)
 }
}
