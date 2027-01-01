'use strict';
// Only local, static strings are inserted as HTML. Treat every MCP field as untrusted text.
window.openConnectors = (() => {
  const providers = {
    runway: {
      name:'Runway', host:'mcp.runwayml.com/mcp',
      description:'Generate images and videos, edit shots and check render progress with your Runway account.',
      billing:'Each generation and retry can spend Runway credits.'
    },
    higgsfield: {
      name:'Higgsfield', host:'mcp.higgsfield.ai/mcp',
      description:'Explore image, video, character and audio tools available with an active Higgsfield subscription.',
      billing:'Generation can spend Higgsfield plan credits.'
    }
  };
  const box=el('dialog');
  box.id='connectorDialog';
  box.setAttribute('aria-labelledby','mc-title');
  box.addEventListener('paste',e=>e.stopPropagation());
  box.addEventListener('keydown',e=>e.stopPropagation());
  document.body.append(box);
  let last='runway';
  const labels=name=>name.replace(/[_-]+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^\w/,c=>c.toUpperCase());

  function open(preferred,prompt='',mode=''){
    if(box.open)return;
    const lipSync=preferred==='higgsfield'&&mode==='lip-sync';
    if(lipSync)prompt='';
    let provider=Object.hasOwn(providers,preferred)?preferred:last;
    let pending='',page=0,tools=[],active=null;
    const session=window.pywebview?.api?.connectors;
    const get=key=>box.querySelector('#mc-'+key);
    const say=(text,danger=false)=>{
      get('status').textContent=text;
      get('status').classList.toggle('mc-error',danger);
    };
    box.innerHTML=''+
      '<div class="mc-heading"><h2 id="mc-title">Connected tools</h2><button id="mc-close" class="round" aria-label="Close"></button></div>'+
      '<div class="mc-tabs" role="group" aria-label="MCP providers"><button data-remote="runway">Runway</button><button data-remote="higgsfield">Higgsfield</button></div>'+
      '<div id="mc-disconnected">'+
        '<div class="mc-intro"><div class="mc-kicker">Official MCP server</div><h3 id="mc-endpoint"></h3><p id="mc-description"></p></div>'+
        '<p>Sign in with your browser. Access lasts for this session. Disconnect here to clear it on this device.</p>'+
        '<p>No project files are attached. Review each request before sending. <span id="mc-billing"></span></p>'+
        '<button id="mc-connect" class="primary"></button>'+
      '</div>'+
      '<div id="mc-connected" hidden>'+
        '<div class="mc-heading"><strong id="mc-count"></strong><div class="mc-actions"><button id="mc-refresh" class="small">Refresh tools</button><button id="mc-disconnect" class="small">Disconnect</button></div></div>'+
        '<div class="mc-browser"><div class="mc-picker"><input id="mc-search" type="search" placeholder="Search tools" aria-label="Search tools"><div id="mc-list"></div></div><div id="mc-form"></div></div>'+
      '</div>'+
      '<div class="mc-heading"><p id="mc-status" role="status" aria-live="polite"></p><button class="small" id="mc-cancel" hidden>Cancel sign-in</button></div>';
    const tabs=box.querySelectorAll('[data-remote]');
    if(lipSync){
      box.querySelector('.mc-tabs').hidden=true;
      get('title').textContent='Higgsfield · Lip sync';
      const details=el('p','mc-description','Higgsfield processes inputs in the cloud and can charge credits. Use only authorized media in your provider account. Studio does not upload your files. Check the price before confirming each request. Import the finished video into Director manually.');
      get('disconnected').before(details)
    }
    get('close').innerHTML=icon('x');
    get('close').onclick=()=>box.close();
    const abort=()=>session(token,{provider,action:'cancelSignIn'}).catch(()=>{});
    get('cancel').onclick=()=>{abort();say('Cancelling sign-in…')};
    box.onclose=()=>{
      if(pending==='connect')abort();
      page++;
      box.replaceChildren();
    };
    async function send(action, fields, apply){
      if(pending||!session)return;
      if(window.VGOffline?.()&&!['status','disconnect','cancelSignIn'].includes(action)){
        say('Offline mode is on. No request was sent.',true);return
      }
      const current=++page;
      pending=action;
      const lock=box.querySelectorAll('button:enabled:not(#mc-close,#mc-cancel),input:enabled,select:enabled,textarea:enabled');
      lock.forEach(n=>n.disabled=true);
      get('cancel').hidden=action!=='connect';
      say(({connect:'Complete sign-in in your browser, then return here.',refresh:'Fetching available tools…',call:'Waiting for '+providers[provider].name+'…'})[action]||'');
      try{
        const result=await session(token,{provider,action,...fields});
        if(!box.open||current!==page)return;
        if(result?.error) say(result.error+(action==='call'?' Check the account before another attempt.':''),true);
        else {say('');apply(result)}
      }catch(_){
        if(box.open&&current===page)say('Could not reach the connector. Check your provider account before trying again.',true);
      }finally{
        if(current===page&&box.open){
          get('cancel').hidden=true;
          pending='';
          lock.forEach(n=>n.disabled=false);
        }
      }
    }
    function show(result){
      const connected=result.connected;
      get('connected').hidden=!connected;
      get('disconnected').hidden=connected;
      box.classList.toggle('mc-wide',connected);
      const prior=active?.name;
      tools=(result.tools||[]).slice().sort((a,b)=>a.name.localeCompare(b.name));
      if(lipSync){
        const relevant=/\bintone\b|lip[\s_/-]*sync/i;
        tools=tools.filter(t=>relevant.test(t.name.replace(/_/g,' ')+' '+t.description+' '+JSON.stringify(t.schema).replace(/_/g,' ')));
      }
      get('count').textContent='Connected · '+tools.length+' tools';
      get('search').value='';
      get('form').replaceChildren();
      get('list').replaceChildren();
      active=null;
      if(connected){
        if(lipSync&&!tools.length){
          get('form').append(el('p','','Your connected account did not expose an Intone or lip sync tool. Use the provider’s own workspace if available, then import the resulting clip into Director.'));
          return
        }
        const wanted=typeof prompt==='string'&&prompt.trim()&&tools.find(t=>/generate[_-]?video/i.test(t.name));
        pick(tools.find(t=>t.name===prior)||wanted||tools.find(t=>/^(estimate_cost|list_models|check_balance|whoami)$/.test(t.name))||tools[0]);
      }
    }
    function select(p){
      if(pending)return;
      last=provider=p;
      const info=providers[p];
      tabs.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.remote===p)));
      get('endpoint').textContent=info.host;
      get('description').textContent=info.description;
      get('billing').textContent=info.billing;
      get('connect').textContent='Sign in to '+info.name;
      get('connect').disabled=!session;
      show({connected:false});
      if(session)send('status',{},show);
      else say('Open the desktop app to connect an account.');
    }
    function list(){
      const q=get('search').value.trim().toLowerCase();
      const visible=tools.filter(t=>(labels(t.name)+' '+t.name+' '+t.description).toLowerCase().includes(q));
      const shelf=get('list');
      shelf.replaceChildren(...visible.map(tool=>{
        const b=button(labels(tool.name),()=>pick(tool),'mc-tool');
        b.title=tool.name;
        b.setAttribute('aria-pressed',String(tool===active));
        return b;
      }));
      if(!visible.length)shelf.append(el('p','','No matching tools.'));
    }
    function entry(key,schema,required,index){
      const def=schema?.anyOf?.find(s=>s?.type&&s.type!=='null')||schema||{};
      const values=Array.isArray(def.enum)?def.enum:def.type==='boolean'?[true,false]:null;
      const json=Array.isArray(def.type)||['array','object'].includes(def.type)||def.oneOf||def.$ref;
      const numeric=['integer','number'].includes(def.type);
      const text=/prompt|description|script|text|caption|lyrics/i.test(key);
      const wrap=el('div','mc-entry');
      const label=el('label','',labels(key)+(required?' *':''));
      const field=el(values?'select':json||text?'textarea':'input');
      field.id=label.htmlFor='mc-field-'+index;
      field.required=required;
      if(values){
        field.append(new Option(required?'Choose…':'Provider default',''));
        values.forEach((v,i)=>field.append(new Option(typeof v==='string'?v:JSON.stringify(v),String(i))));
      }else{
        if(numeric){
          field.type='number';
          field.step=def.type==='integer'?'1':'any';
          if(Number.isFinite(def.minimum))field.min=def.minimum;
          if(Number.isFinite(def.maximum))field.max=def.maximum;
        }else{
          field.maxLength=Number.isInteger(def.maxLength)&&def.maxLength>0?Math.min(def.maxLength,32768):32768;
          if(json)field.placeholder=def.type==='array'?'JSON array, e.g. []':'JSON value, e.g. {}';
          else if(typeof prompt==='string'&&/^prompt(_?text)?$/i.test(key))field.value=prompt;
        }
        if(def.default!=null)field.placeholder='Default · '+String(def.default).slice(0,90);
        if(field.tagName==='TEXTAREA')field.rows=3;
      }
      wrap.append(label,field);
      if(schema?.description)wrap.append(el('p','',String(schema.description).slice(0,480)));
      return [wrap,(requireValid)=>{
        if(requireValid&&!field.reportValidity())throw Error('Check '+labels(key)+'.');
        if(field.value==='')return undefined;
        if(values)return values[Number(field.value)];
        if(numeric)return field.valueAsNumber;
        if(json){
          try{return JSON.parse(field.value)}catch(_){throw Error('Enter valid JSON for '+labels(key)+'.')}
        }
        return field.value;
      }];
    }
    function pick(tool){
      if(!tool||pending==='call')return;
      active=tool;
      list();
      const form=get('form');
      form.replaceChildren(el('h3','',labels(tool.name)),el('p','mc-name',tool.name));
      if(tool.description)form.append(el('p','mc-description',tool.description));
      const schema=tool.schema||{}, required=Array.isArray(schema.required)?schema.required:[];
      const fields=el('div','mc-fields');
      const items=Object.entries(schema.properties||{}).sort(([a],[b])=>Number(required.includes(b))-Number(required.includes(a)));
      const readers=items.map(([key,def],i)=>{
        const [node,read]=entry(key,def,required.includes(key),i);
        fields.append(node);
        return [key,read];
      });
      const mode=button('Edit JSON',()=>{},'mc-mode');
      const raw=el('textarea','mc-code');
      raw.rows=6;raw.spellcheck=false;raw.setAttribute('aria-label','Tool input JSON');raw.hidden=true;
      const schemaView=el('details','mc-schema');
      schemaView.append(el('summary','','Input schema'),el('pre','',JSON.stringify(schema,null,2)));
      const data=(requireValid=true)=>Object.fromEntries(readers.map(([key,read])=>[key,read(requireValid)]).filter(([,value])=>value!==undefined));
      mode.onclick=()=>{
        try{
          if(raw.hidden)raw.value=JSON.stringify(data(false),null,2);
          raw.hidden=!raw.hidden;fields.hidden=!raw.hidden;
          mode.textContent=raw.hidden?'Edit JSON':'Back to fields';
          say('');
        }catch(e){say(e.message,true)}
      };
      if(!readers.length){
        mode.hidden=true;
        if(schema.$ref||schema.anyOf||schema.oneOf||schema.additionalProperties===true){
          raw.hidden=false;raw.value='{}';
        }else fields.append(el('p','','No inputs required.'));
      }
      const compose=el('div','mc-compose'),confirm=el('div','mc-confirm'),output=el('div','mc-output');
      confirm.hidden=output.hidden=true;
      const review=button('Review request',()=>{
        try{
          const args=raw.hidden?data():JSON.parse(raw.value);
          if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Use a JSON object for the inputs.');
          send('review',{name:tool.name,arguments:args},result=>{
            const back=button('Edit inputs',()=>{compose.hidden=false;confirm.hidden=true;say('')},'small');
            const run=button('Confirm & send',()=>{
              send('call',{ticket:result.ticket,confirmed:true},reply=>{
                const response=el('pre','',reply.text);
                const copy=button('Copy response',async()=>{
                  try{await navigator.clipboard.writeText(reply.text);say('Response copied.')}
                  catch(_){say('Select the response and copy it manually.')}
                },'small');
                output.replaceChildren(el('strong','',reply.failed?'Provider error':'Provider response'),response,copy);
                output.hidden=false;
                output.scrollIntoView({block:'nearest'});
              });
              confirm.hidden=true;compose.hidden=false;
            },'primary');
            const actions=el('div','mc-actions');
            actions.append(back,run);
            confirm.replaceChildren(el('strong','','Send to '+providers[provider].name+'?'),
              el('p','',lipSync?'Higgsfield will process the inputs below in the cloud. Confirm only if you have permission to use the voice and likeness and accept the provider’s credit charges. Each retry can cost extra.':'This sends the inputs below and may change your account or spend credits. Check model, quantity and pricing first.'),
              el('pre','',result.request),actions);
            confirm.hidden=false;compose.hidden=output.hidden=true;
            form.scrollTop=0;
          });
        }catch(e){say(e instanceof SyntaxError?'Enter valid JSON for this request.':e.message,true)}
      },'primary');
      const controls=el('div','mc-actions');
      controls.append(mode,review);
      compose.append(fields,raw,schemaView,controls);
      form.append(compose,confirm,output);
      form.scrollTop=0;
    }
    tabs.forEach(b=>b.onclick=()=>select(b.dataset.remote));
    get('search').oninput=list;
    get('connect').onclick=()=>send('connect',{confirmed:true},show);
    get('refresh').onclick=()=>send('refresh',{},show);
    get('disconnect').onclick=()=>send('disconnect',{},show);
    box.showModal();select(provider);
  }
  return open;
})();
