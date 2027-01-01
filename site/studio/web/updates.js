'use strict';
(()=>{
 const open=document.getElementById('appUpdates');
 const box=document.createElement('dialog');
 box.id='releaseDialog';box.setAttribute('aria-labelledby','releaseTitle');
 box.innerHTML='<div class="releaseTop"><div><small>VIDEO GEN STUDIO</small><h2 id="releaseTitle">Updates & connections</h2></div><button class="round" id="releaseClose" aria-label="Close updates">×</button></div>'+
 '<section><div class="releaseHeading"><strong id="releaseVersion">Desktop app</strong><span id="releaseBadge"></span></div>'+
 '<p id="releaseMessage" role="status"></p><p id="releaseNotes"></p><p id="releaseSafety" hidden>Studio will save a project snapshot before restarting. Studio will reopen this project. Media and model folders stay in place.</p>'+
 '<div class="releaseActions"><button id="releaseApply" hidden>Update & restart</button><button id="releaseLater" hidden>Remind me later</button><button id="releaseCheck">Check for updates</button></div></section>'+
 '<details id="releaseHistory" hidden><summary>What’s new in this version</summary><p id="releaseCurrent"></p></details>'+
 '<label class="releaseToggle"><input id="releaseAuto" type="checkbox">Check for updates on startup</label>'+
 '<p id="releaseCatalog">Checks videogen.fun for signed releases and model lists. Model downloads are always manual.</p>'+
 '<button id="releaseMcp"><span><strong>Creative connections</strong><small>Runway and Higgsfield · MCP</small></span>↗</button>';
 document.body.append(box);
 const node=id=>box.querySelector('#release'+id);
 let latest, busy=false, initialized=false;
 const api=()=>window.pywebview?.api?.updates;
 const bridge=async(action,extra={})=>{
   if(!api())throw Error('Open the installed desktop app to manage updates.');
   const result=await window.pywebview.api.updates(token,{action,...extra});
   if(!result||result.error)throw Error(result?.error||'Unable to check for updates.');
   return result;
 };
 function freeze(b){
   busy=b; for(const n of box.querySelectorAll('button,input'))n.disabled=b;
 }
 function paint(s,checked=false){
   latest=s;
   node('Version').textContent='Studio '+s.current;
   node('Auto').checked=s.automatic;
   node('Current').textContent=s.currentNotes||'';
   node('History').hidden=!s.currentNotes;
   node('Message').textContent=s.available?'Version '+s.latest+' is ready.':checked?'You’re up to date.':'Check for new releases and model revisions.';
   node('Notes').textContent=s.available?s.notes:'';
   node('Badge').textContent=s.available?'Verified update':s.catalog?'Catalog '+s.catalog:'';
   node('Apply').hidden=node('Later').hidden=node('Safety').hidden=!s.available;
   open.classList.toggle('has-release',!!s.available);
   open.title=s.available?'Update to Studio '+s.latest:'Updates and connections';
 }
 async function check(automatic=false){
   if(window.VGOffline?.()){if(!automatic)node('Message').textContent='Turn off Offline mode to check for updates.';return}
   if(busy)return;
   freeze(true);node('Message').textContent='Checking for signed updates…';
   try{
     const s=await bridge('check');paint(s,true);if(s.catalog)window.StudioModels?.refreshCatalog?.();
     if(automatic&&s.available&&s.snooze!==s.latest)notice('Studio '+s.latest+' is ready. Open Updates to review it.');
   }catch(e){if(latest)paint({...latest,latest:'',available:false});node('Message').textContent=e.message;node('Apply').hidden=node('Later').hidden=true}
   finally{freeze(false)}
 }
 open.addEventListener('click',()=>{
   if(!api()){node('Message').textContent='Updates are available in the desktop app.';node('Auto').disabled=node('Check').disabled=true}
   box.showModal();
 });
 box.oncancel=e=>{if(busy)e.preventDefault()};
 node('Close').onclick=()=>box.close();
 node('Check').onclick=()=>check();
 node('Mcp').onclick=()=>{box.close();window.openConnectors()};
 node('Later').onclick=async()=>{try{await bridge('later');box.close()}catch(e){node('Message').textContent=e.message}};
 node('Auto').onchange=async()=>{
   try{paint(await bridge('automatic',{value:node('Auto').checked}),!!latest?.latest)}
   catch(e){node('Auto').checked=!node('Auto').checked;node('Message').textContent=e.message}
 };
 node('Apply').onclick=async()=>{
   if(busy||!latest?.available)return;
   freeze(true);
   try{
     if(sending||restoring||StudioEditor.isImporting())throw Error('Finish importing or saving your project first.');
     node('Message').textContent='Saving your work…';
     if(currentProject)await saveProject('snapshot');
     else await saveProject('create','Before update · '+new Date().toLocaleString());
     node('Message').textContent='Preparing Studio '+latest.latest+'… Keep this window open.';
     await bridge('install',{version:latest.latest,project:currentProject?.id});
     node('Message').textContent='Restarting Studio…';
   }catch(e){node('Message').textContent=e.message;freeze(false)}
 };
 async function ready(){
   if(initialized||!api())return;
   initialized=true;
   try{
     const s=await bridge('ready');paint(s);
     if(s.resume&&/^[0-9a-f]{24}$/.test(s.resume)){
       try{await restoreProject(s.resume);notice('Studio '+s.current+' installed. Your project is open.')}
       catch{notice('Studio updated. Reopen your saved work in Projects.')}
     }
     if(s.recovered)notice('The update could not start. Your previous version has been restored.');
     if(s.automatic)setTimeout(()=>{if(latest?.automatic&&!latest?.latest)check(true)},2400);
   }catch(e){node('Message').textContent=e.message}
 }
 window.addEventListener('pywebviewready',ready);ready();
})();
