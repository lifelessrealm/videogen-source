'use strict';
window.StudioSystem=(()=>{
 const gb=n=>n>=2**30?(n/2**30).toFixed(1)+' GB':(n/2**20).toFixed(1)+' MB';
 const pct=n=>Number.isFinite(n)?n+'%':'—';
 window.VGOffline=()=>Boolean(state.offline);
 function reflect(){
  const off=window.VGOffline();
  document.documentElement.classList.toggle('vg-offline',off);
  const link=$('systemShortcut');
  if(link)link.textContent=off?'Studio status · Offline mode on':'Studio status & offline mode';
  $('system').title=off?'Studio status · Offline mode on':'Studio status'
 }
 document.addEventListener('DOMContentLoaded',()=>{
  const link=button('Studio status & offline mode',()=>{$('releaseDialog').close();$('system').click()},'small');
  link.id='systemShortcut';$('releaseDialog')?.append(link);reflect()
 });
 function dashboard(box){
  const card=el('section','sysCard'),body=el('div','sysStats'),error=el('div','sysError');
  const toggle=el('input');toggle.type='checkbox';toggle.id='offlineToggle';toggle.checked=window.VGOffline();
  const label=el('label','sysMode');label.append(el('strong','','Offline mode'),toggle);
  const info=el('small','','Blocks new cloud requests, connector calls, model installs and imports, and update checks. Installed local tools stay available.');
  error.setAttribute('role','alert');card.append(body,label,info,error);box.append(card);
  toggle.onchange=async()=>{
   toggle.disabled=true;error.textContent='';
   try{
    const result=await api('system',{action:'offline',enabled:toggle.checked});
    state.offline=result.offline;reflect()
   }catch(e){toggle.checked=!!state.offline;error.textContent=e.message}
   finally{toggle.disabled=false}
  };
  function meter(name,value,fraction){
   const node=el('div','sysMeter'),track=el('div','sysTrack'),bar=el('div');
   const percent=Math.max(0,Math.min(100,Math.round(100*fraction)));
   if(Number.isFinite(percent)){bar.style.width=percent+'%';track.append(bar)}
   node.append(el('small','',name),el('b','',value),track);
   return node
  }
  let timer;
  async function draw(){
   if(!card.isConnected||!$('dialog').open)return;
   if(!document.hidden)try{
    const s=await api('system',{action:'hardware'}),nodes=[];
    nodes.push(meter('CPU · '+s.threads+' threads',pct(s.cpu),s.cpu==null?NaN:s.cpu/100));
    if(s.ram)nodes.push(meter('Memory',gb(s.ram-s.available)+' / '+gb(s.ram),1-s.available/s.ram));
    for(const g of s.gpus||[]){
     nodes.push(meter('GPU · '+g.name,pct(g.usage)+(g.temp==null?'':'  ·  '+g.temp+' °C'),g.usage==null?NaN:g.usage/100));
     if(g.capacity&&g.used!=null)nodes.push(meter('VRAM',gb(g.used*2**20)+' / '+gb(g.capacity*2**20),g.used/g.capacity))
    }
    if(s.disk)nodes.push(meter('Studio drive',gb(s.free)+' free',1-s.free/s.disk));
    body.replaceChildren(...nodes);
    if(!toggle.disabled){toggle.checked=!!s.offline;state.offline=s.offline;reflect()}
   }catch{body.textContent='Live usage unavailable.'}
   if(card.isConnected&&$('dialog').open)timer=setTimeout(draw,3000)
  }
  $('dialog').addEventListener('close',()=>clearTimeout(timer),{once:true});draw()
 }
 function message(text){
  if(workMode==='projects')workMsg(text);else notice(text)
 }
 function projectTools(body){
  const input=el('input');input.hidden=true;input.type='file';input.accept='.vgproject';input.id='projectFile';
  const row=line(groupTitle('Portable projects','Move a saved draft and its linked media. Only import projects you trust.'),
   actionBtn('Import project',()=>{if(!projectsBusy)input.click()}),input);
  row.classList.add('portableTools');body.append(row);
  input.onchange=()=>safeWork(()=>projectAction(async()=>{
   const file=input.files[0];input.value='';if(!file)return;
   if(!file.name.toLowerCase().endsWith('.vgproject'))throw Error('Select a .vgproject file.');
   message('Checking media and importing a new copy…');
   const r=await fetch('/api/project-import',{method:'POST',headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:file});
   const data=await r.json();if(!r.ok)throw Error(data.error||'Could not import this project.');
   if(workMode==='projects')await projectsView();
   message('Imported '+data.project.name+'. Open the new copy to edit.')
  }))
 }
 function exportButton(row,rec){
  const btn=actionBtn('Export',()=>projectAction(async()=>{
   const version=+row.querySelector('select')?.value||undefined;
   message('Saving the project and copying linked media…');
   btn.disabled=true;
   try{
    if(currentProject?.id===rec.id&&!version)await saveBeforeClose();
    const out=await api('project-export',{id:rec.id,version});
    message('Saved '+out.file+' · '+gb(out.bytes)+' in Exports');
    if(row.isConnected&&!row.querySelector('.openExports'))row.append(actionBtn('Open folder',()=>api('folder',{exports:true}),'small openExports'))
   }finally{btn.disabled=false}
  }));
  btn.title='Export this version with its media, prompts and reference recordings. Models and custom fonts stay on this computer.';
  btn.classList.add('projectExport');row.insertBefore(btn,row.querySelector('.projectDelete'))
 }
 return {dashboard,projectTools,exportButton,reflect}
})();
