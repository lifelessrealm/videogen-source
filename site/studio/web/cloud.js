'use strict';
window.StudioCloud=(()=>{
 const catalog={openai:['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-5.4','gpt-5-mini'],anthropic:['claude-sonnet-5-6','claude-opus-5-6','claude-haiku-5-5','claude-sonnet-4-6'],xai:['grok-4.7','grok-4.3']};
 const names={openai:'OpenAI',anthropic:'Anthropic',xai:'Grok'};
 const defaultGrok=catalog.xai;
 const savedModels={};
 let provider='openai';
 const box=el('dialog');box.id='cloudDialog';box.setAttribute('aria-labelledby','cc-name');
 document.body.append(box);
 function open(task,text='',apply,initial){
  if(box.open)return;
  box.innerHTML=`
  <div class="row"><h2 id="cc-name"></h2><button id="cc-close" class="round" aria-label="Close">${icon('x')}</button></div>
  <p class="cc-note">Local tools stay on this device. Only a request you send here uses a cloud API. Provider charges and data policies apply.</p>
  <div id="cc-tabs"><button data-provider="openai">OpenAI · GPT</button><button data-provider="anthropic">Anthropic · Claude</button><button data-provider="xai">xAI · Grok</button></div>
  <div id="cc-grok" hidden>
   <p>Grok uses a developer API key. X Premium alone doesn’t cover these requests. API charges may apply.</p>
   <div class="cc-actions">
    <button class="small" id="cc-console" title="Open the Grok API console in your browser">Get API key ↗</button>
    <button class="small" id="cc-check" hidden title="Ask Grok for your available text models without sending a prompt">Test connection</button>
   </div>
   <p id="cc-verified" role="status" hidden></p>
  </div>
  <div id="cc-keys">
   <label for="cc-key">API key</label>
   <input id="cc-key" type="password" maxlength="512" autocomplete="off" spellcheck="false" placeholder="Paste a provider API key">
   <p class="cc-note" id="cc-general">Use a developer API key from the provider. A chat subscription alone won’t connect an API.</p>
   <label class="cc-remember"><input type="checkbox" id="cc-keep"> Remember in Windows Credential Manager or macOS Keychain</label>
   <div class="row"><button class="small" id="cc-save">Use for this session</button><button id="cc-delete" class="small" hidden>Remove saved key</button></div>
  </div>
  <div class="row"><b id="cc-state"></b><button id="cc-edit" class="small" hidden>Manage key</button></div>
  <div id="cc-sending">
    <label for="cc-model">Model ID</label><input list="cc-options" id="cc-model" maxlength="120" spellcheck="false"><datalist id="cc-options"></datalist>
    <label for="cc-text">Text to send</label><textarea rows="4" id="cc-text"></textarea>
    <p class="cc-note">Only this text and the task instructions go to the provider. No media or project files are attached.</p>
    <button class="primary" id="cc-go"></button>
  </div>
  <div id="cc-result" hidden><label for="cc-output">Review suggestion</label><textarea id="cc-output" rows="6" maxlength="2400"></textarea><button class="primary" id="cc-apply">Use revised prompt</button></div>
  <p role="status" id="cc-msg"></p>`;
  const get=id=>box.querySelector('#cc-'+id);
  const bridge=window.pywebview?.api?.cloud;
  const msg=value=>get('msg').textContent=value;
  let epoch=0,busy=false,connected=false;
  const key=get('key');
  get('name').textContent=task==='plan'?'Cloud planner':task==='prompt'?'Refine prompt':'Cloud API keys';
  get('sending').hidden=task==='settings';
  get('text').maxLength=task==='plan'?6000:2400;
  get('text').value=text;
  get('close').onclick=()=>box.close();
  box.onclose=()=>{epoch++;key.value='';box.replaceChildren()};
  function show(state){
   connected=['saved','session'].includes(state);
   get('state').textContent=names[provider]+' · '+({saved:'Key saved on this device',session:'Session key in use'}[state]||'No key connected');
   get('keys').hidden=connected&&task!=='settings';
   get('edit').hidden=!get('keys').hidden;
   get('delete').hidden=!connected;
   get('check').hidden=provider!=='xai'||!connected;
   get('delete').textContent=state==='session'?'Clear session key':'Remove saved key';
   get('delete').onclick=()=>call(state==='session'?'clear':'remove');
   get('go').disabled=!connected;
   get('go').textContent='Send to '+names[provider]+(task==='plan'?' · Plan shots':' · Refine prompt')
  }
  async function call(action,extra={}){
   if(!bridge)return msg('Open Video Gen in the desktop window to manage API keys.');
   if(busy)return;
   const current=++epoch;
   busy=true;
   box.querySelectorAll('input,button:not(#cc-close),textarea').forEach(e=>e.disabled=true);
   if(['check','save','session','remove','clear'].includes(action))get('verified').hidden=true;
   msg(action==='check'?'Checking available Grok models…':action===task?'Waiting for '+names[provider]+'…':'');
   try{
    const result=await bridge(token,{provider,action,...extra});
    if(epoch!==current||!box.open)return;
    if(result.error)throw Error(result.error);
    if(action==='console'){msg('Create a key in your browser, then paste it here.');return}
    if(action==='check'){
     const models=result.models;
     if(!Array.isArray(models))throw Error('Grok did not return a model list.');
     const status=get('verified');
     status.textContent=models.length?'Connected to Grok · '+models.slice(0,4).join(', ')+(models.length>4?' and more':''):'Key accepted. No compatible text models were listed.';
     status.hidden=false;msg('');
     if(models.length){
      catalog.xai=[...new Set([...defaultGrok.filter(m=>models.includes(m)),...models])];
      populateModels();
      window.dispatchEvent(new Event('studio-cloud-models'));
     }
     return
    }
    if(action==='plan'){box.close();apply(result.shots);return}
    if(action==='prompt'){
     get('output').value=result.text;get('result').hidden=false;
     get('apply').onclick=()=>{if(get('output').value.trim()){apply(get('output').value.trim());box.close()}};
     msg('Review before replacing your original prompt.');get('result').scrollIntoView({block:'nearest'})
    }else{
     if(provider==='xai'&&['save','session','remove','clear'].includes(action)){
      catalog.xai=defaultGrok;delete savedModels.xai;
      populateModels();window.dispatchEvent(new Event('studio-cloud-models'))
     }
     if(action==='clear'){busy=false;return call('status')}
     show(result.state)
    }
   }catch(e){if(epoch===current)msg(e.message)}
   finally{
    if(epoch===current&&box.open){
     busy=false;box.querySelectorAll('input,button,textarea').forEach(e=>e.disabled=false);
     get('go').disabled=!connected;
    }
   }
  }
  function populateModels(){
   const ids=catalog[provider],saved=savedModels[provider];
   get('model').value=saved&&!(provider==='xai'&&catalog.xai!==defaultGrok&&!ids.includes(saved))?saved:ids[0];
   get('options').replaceChildren(...ids.map(m=>new Option(m,m)))
  }
  function select(id){
   provider=id;key.value='';get('keep').checked=false;get('keep').onchange();
   box.querySelectorAll('[data-provider]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.provider===provider)));
   get('grok').hidden=provider!=='xai';get('general').hidden=provider==='xai';
   get('verified').hidden=true;get('output').value='';
   key.placeholder=provider==='xai'?'Paste your Grok API key':'Paste a provider API key';
   populateModels();
   get('result').hidden=true;show('empty');call('status')
  }
  get('console').onclick=()=>call('console',{confirmed:true});
  get('check').onclick=()=>call('check',{confirmed:true});
  get('model').onchange=()=>savedModels[provider]=get('model').value.trim();
  get('edit').onclick=()=>{get('keys').hidden=false;get('edit').hidden=true;key.focus()};
  get('keep').onchange=()=>get('save').textContent=get('keep').checked?'Save key on device':'Use for this session';
  get('save').onclick=()=>{
   const secret=key.value.trim();if(!secret)return msg('Enter an API key first.');
   key.value='';call(get('keep').checked?'save':'session',{key:secret})
  };
  get('go').onclick=()=>{
   const input=get('text').value.trim();
   if(!input)return msg('Enter some text first.');
   get('result').hidden=true;
   call(task,{text:input,model:get('model').value.trim(),confirmed:true})
  };
  box.querySelectorAll('[data-provider]').forEach(b=>b.onclick=()=>select(b.dataset.provider));
  box.showModal();select(Object.hasOwn(catalog,initial)?initial:provider);
  if(!bridge)box.querySelectorAll('input,textarea,button:not(#cc-close)').forEach(n=>n.disabled=true);
 }
 const refine=button('Refine with AI',()=>open('prompt',$('prompt').value,value=>{$('prompt').value=value;controls();draftChanged()}),'');
 refine.id='cloudRefine';refine.title='Optional · Send a prompt to OpenAI, Claude or Grok';
 $('count').before(refine);
 return {catalog,names,settings:id=>open('settings','',null,id),plan:(text,apply)=>open('plan',text,apply)}
})();
