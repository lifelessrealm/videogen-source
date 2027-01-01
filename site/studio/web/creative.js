'use strict';
// Image and audio drafts only hold project-local IDs, never object URLs or absolute paths.
window.StudioCreative = (() => {
  const modes = {
    image: {
      generate:['Text to image','Generate image'],
      inpaint:['Replace a region','Replace selection'],
      cutout:['Remove background','Remove background'],
      upscale:['Upscale picture','Upscale image']
    },
    narrate: {
      speak:['Text to speech','Create narration'],
      record:['Record or extract audio','Save audio'],
      clean:['Reduce noise','Clean recording'],
      captions:['Automatic captions','Generate captions'],
      stems:['Separate stems','Extract stem'],
      convert:['Voice profile','Convert voice']
    }
  };
  const packs = {
    sd15:'Stable Diffusion 1.5',sdxl:'SDXL Base 1.0',u2netp:'U²-Net Portable',realesrgan:'Real-ESRGAN 4×',
    mdx:'MDX Inst HQ 3',voice:'Seed-VC',whisper_tiny:'Whisper Tiny',whisper_base:'Whisper Base'
  };
  const forms = {};
  // A rendered result replaces the brush canvas. Keep its pixels for prompt variations.
  const masks = new WeakMap();
  const current = k => forms[k] ||= defaults(k);
  const get = key => $('creative-'+key);
  const identify = (n,key) => {n.id='creative-'+key;return n};
  const box = (cls,...nodes) => {const b=el('div',cls);b.append(...nodes);return b};
  const pair = (...args) => box('two',...args);
  const tip = value => el('p','tip',value);
  const extension = a => '.'+String(a.name).split('.').at(-1).toLowerCase();
  const assetURL = a => a.id.startsWith('job.')?'/media/'+encodeURIComponent(a.id.slice(4)):'/asset/'+encodeURIComponent(a.id);
  const clone = a => JSON.parse(JSON.stringify(a));
  const asset = (s,key='source') => s.assets?.[key]?.[0];
  const profiled = s => s.operation==='convert'||(s.operation==='speak'&&s.useProfile);
  const label = k => modes[k][current(k).operation][1];
  let recording, busy=0, profiles=null, speakerList=null, imageObserver;
  document.addEventListener('voiceprofileschange',()=>{
    profiles=null;
    if(tool==='narrate'&&profiled(current('narrate'))&&!recording)mount('narrate')
  });

  function defaults(k){
    const has = name => typeof state!=='undefined'&&state.available?.[name];
    let s={model:k, assets:{}, prompt:'', seed:''};
    if(k==='image')Object.assign(s,{
      operation:'generate',checkpoint:!has('sd15')&&has('sdxl')?'sdxl':'sd15',ratio:'square',
      guidance:7,steps:22,negative:'',brush:6,feather:4,strokes:[],scale:2,tolerance:30,
      background:has('u2netp')?'u2netp':'color',upscaler:'lanczos'
    });
    else Object.assign(s,{
      operation:'speak',speaker:'',speed:100,reduction:12,language:'auto',translation:'original',
      transcriber:!has('whisper_tiny')&&has('whisper_base')?'whisper_base':'whisper_tiny',
      part:'vocals',useProfile:false,authorized:false
    });
    return s
  }

  function persist(){
    window.draftChanged?.();
  }
  function refreshDraft(s, rebuild=true){
    persist();
    if(tool!==s.model||forms[tool]!==s)return;
    active=null;prev='';recent='';
    if(rebuild)mount(s.model);
    paint()
  }
  function field(title,key,input){
    const caption=el('label','',title);caption.htmlFor='creative-'+key;
    return box('creativeField',caption,input)
  }
  function select(s,key,title,options,onChange){
    const input=identify(el('select'),key);
    const list=Array.isArray(options)?options:Object.entries(options);
    for(const [value,display] of list)input.add(new Option(display,value));
    input.value=String(s[key]);
    input.onchange=()=>{
      s[key]=typeof s[key]==='number'?Number(input.value):input.value;
      if(onChange)onChange(s);else {persist();window.controls()}
    };
    return field(title,key,box('select',input,glyph('down')))
  }
  function input(s,key,title,type,props={}){
    const n=identify(el(type==='textarea'?'textarea':'input'),key);
    if(type!=='textarea')n.type=type;
    Object.assign(n,props);
    n.value=s[key]??'';
    n.oninput=()=>{
      s[key]=['number','range'].includes(type)&&n.value!==''?Number(n.value):n.value;
      if(type==='range')n.parentNode.querySelector('output').value=n.value;
      persist();window.controls()
    };
    const control=type==='range'?box('creativeRange',n,el('output','',n.value)):n;
    return field(title,key,control)
  }
  function checkbox(s,key,title,rebuild){
    const n=identify(el('input'),key);
    n.type='checkbox';n.checked=!!s[key];
    n.onchange=()=>{
      s[key]=n.checked;
      if(rebuild)refreshDraft(s);
      else {persist();window.controls()}
    };
    const label=el('label','creativeCheck');label.append(n,el('span','',title));return label
  }
  function action(title,iconKey,handler,cls='small'){
    const b=button(title,handler,cls);
    if(iconKey)b.prepend(glyph(iconKey));
    return b
  }
  function more(title,...nodes){
    const d=el('details','more'),sum=el('summary','',title);
    sum.prepend(glyph('sliders'));sum.append(glyph('down'));
    d.append(sum,...nodes);return d
  }
  function mode(s,key){
    if(recording){notice('Finish recording before changing tools.');mount(s.model);return}
    s.operation=key;refreshDraft(s)
  }
  function setAsset(s,key,item){
    s.assets[key]=item?[{name:item.name,id:item.id}]:[];
    if(key==='source'&&s.model==='image'){masks.delete(s);s.strokes=[];s.assets.mask=[]}
    if(key==='reference')s.authorized=false;
    refreshDraft(s)
  }
  async function upload(file){
    const r=await fetch('/api/upload?name='+encodeURIComponent(file.name),{
      method:'POST',headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:file
    });
    if(!r.ok)throw Error((await r.json()).error||'Import failed.');
    return {name:file.name,id:(await r.json()).id}
  }
  function accept(s){
    return s.model==='image'?fileTypes.image:fileTypes.audio+','+fileTypes.video
  }
  async function importFile(s,key,file){
    if(!file)return;
    if(!accept(s).split(',').includes(extension(file)))return notice('Choose a supported '+(s.model==='image'?'picture.':'audio or video file.'));
    busy++;window.controls();
    try{
      const item=await upload(file);
      if(forms[s.model]===s)setAsset(s,key,item);
    }catch(err){notice(err.message)}finally{busy--;window.controls()}
  }
  function selectLibrary(s,key){
    const jobs=libraryJobs().filter(j=>j.status==='done'&&accept(s).split(',').includes('.'+fileExt(j)));
    dialog('Choose from Library',jobs.length?'':'No matching items yet. Choose a file from your computer.');
    for(const j of jobs){
      const choose=button('',()=>{
        $('dialog').close();setAsset(s,key,fromJob(j))
      },'libraryChoice');
      if(j.thumb){
        const thumb=el('img');thumb.alt='';thumb.src='/poster/'+j.id;choose.append(thumb)
      }else choose.append(glyph(fileExt(j)==='mp3'?'music':'film'));
      choose.append(box('',el('strong','',j.settings.prompt),el('small','',j.file)));
      $('about').append(choose)
    }
  }
  function source(s,key,title){
    const file=identify(el('input'),key);
    file.type='file';file.hidden=true;file.accept=accept(s);
    file.onchange=()=>{importFile(s,key,file.files[0]);file.value=''};
    const cap=el('label','',title);cap.htmlFor=file.id;
    const from=action('From Library','grid',()=>selectLibrary(s,key),'fromLibrary');
    const area=box('dropzone',file);
    const currentAsset=asset(s,key);
    if(currentAsset){
      const icon=s.model==='image'?'upload':'music';
      const link=action('',icon,()=>previewAsset({...currentAsset,url:assetURL(currentAsset)}),'fileTitle');
      link.append(el('span','',currentAsset.name));
      const remove=action('','x',()=>setAsset(s,key,null),'move');
      remove.title='Remove '+currentAsset.name;remove.setAttribute('aria-label',remove.title);
      area.append(box('fileLine',link,remove))
    }else {
      area.append(action(s.model==='image'?'Add a picture':'Add audio or video',s.model==='image'?'upload':'music',()=>file.click(),'addFile'))
    }
    area.ondragover=e=>{e.preventDefault();area.classList.add('drag')};
    area.ondragleave=()=>area.classList.remove('drag');
    area.ondrop=e=>{
      e.preventDefault();e.stopPropagation();area.classList.remove('drag');
      importFile(s,key,e.dataTransfer.files[0])
    };
    return box('asset',box('row',cap,from),area)
  }

  function imagePanel(panel,s){
    const op=s.operation,editing=op==='inpaint';
    if(op!=='generate')panel.append(source(s,'source','Original picture'));
    if(op==='generate'||editing){
      panel.append(select(s,'checkpoint','Model',{sd15:packs.sd15,sdxl:packs.sdxl}),
        input(s,'prompt',editing?'Describe the replacement':'Prompt','textarea',{
          maxLength:2400,placeholder:editing?'A ceramic vase with delicate blue flowers…':'Describe your subject, lighting and style…'
        }));
      if(editing){
        const undo=action('Undo stroke','reset',()=>{s.strokes.pop();refreshDraft(s,false)});
        const clear=action('Clear mask','x',()=>{s.strokes=[];s.assets.mask=[];refreshDraft(s,false)});
        panel.append(input(s,'brush','Brush size · % of picture','range',{min:1,max:25}),box('creativeButtons',undo,clear));
      }else{
        panel.append(select(s,'ratio','Shape',{square:'1:1 · Square',wide:'Wide',tall:'Portrait'}));
        if(window.StudioKit)panel.append(action('Enhance prompt','stars',()=>StudioKit.open('enhance',{target:'image'}),'small'))
      }
      const advanced=more('Generation settings',
        pair(input(s,'steps','Steps','number',{min:5,max:60}),input(s,'guidance','Guidance','number',{min:1,max:15})),
        input(s,'seed','Seed','number',{min:0,max:4294967295,placeholder:'Random'}),
        input(s,'negative','Negative prompt','textarea',{maxLength:1200,placeholder:'Anything you want to avoid…'}));
      if(editing)advanced.append(input(s,'feather','Edge softness · px','range',{min:0,max:30}));
      panel.append(advanced);
    }else if(op==='cutout'){
      panel.append(select(s,'background','Method',{color:'Uniform background',u2netp:'U²-Net · Subject detection'},()=>refreshDraft(s)));
      if(s.background==='color')panel.append(input(s,'tolerance','Color tolerance','range',{min:1,max:160}),
        tip('For solid backgrounds. Keep the subject away from the outer edge, which is used to estimate the background color.'));
      else panel.append(tip('The local model estimates the subject and exports a transparent PNG. Check fine detail at the edges.'));
    }else{
      panel.append(select(s,'upscaler','Method',{lanczos:'Lanczos · Sharpen',realesrgan:'Real-ESRGAN · AI texture'}),
        select(s,'scale','Enlargement',[[2,'2×'],[4,'4×']]),
        tip('Lanczos works without a model. Real-ESRGAN estimates additional texture at 4× and can scale the result back to 2×.'))
    }
  }

  function stopRecording(discard=false){
    if(!recording)return;
    const session=recording;
    session.discard=discard;
    if(session.recorder?.state==='recording')session.recorder.stop();
    session.stream?.getTracks().forEach(t=>t.stop());
    clearInterval(session.timer);
    recording=null;
    if(session.button.isConnected)session.button.textContent='Record again';
    window.controls()
  }
  async function record(s,key,b){
    if(recording){stopRecording();return}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)return notice('Microphone recording is unavailable here. Import a recording instead.');
    const session={button:b,discard:false};
    recording=session;
    b.textContent='Waiting for microphone…';window.controls();
    try {
      const stream=session.stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(session!==recording){stream.getTracks().forEach(t=>t.stop());return}
      const chunks=[],rec=session.recorder=new MediaRecorder(stream);
      rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
      rec.onerror=()=>{if(recording===session)stopRecording(true);notice('Recording stopped. Check your microphone.')};
      rec.onstop=()=>{
        if(recording===session)stopRecording();
        if(session.discard||!chunks.length)return;
        const type=chunks[0].type,ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';
        importFile(s,key,new File(chunks,'Recording-'+Date.now()+'.'+ext,{type}))
      };
      const start=Date.now();
      rec.start(1000);b.textContent='Stop · 0:00';
      session.timer=setInterval(()=>{
        const secs=Math.floor((Date.now()-start)/1000);
        b.textContent='Stop · '+Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
        if(secs>=(key==='reference'?10:1800))stopRecording()
      },250)
    }catch{
      if(session===recording)stopRecording(true);
      notice('Allow microphone access in system settings, or import an audio file.')
    }
  }
  function mic(s,key){
    const b=action(key==='reference'?'Record a 10 s sample':'Record microphone','voice',()=>record(s,key,b),'small creativeMic');
    return b
  }
  async function loadVoices(s,selectBox){
    try{
      speakerList ||= (await api('speakers')).voices||[];
      if(!selectBox.isConnected)return;
      selectBox.replaceChildren(new Option('System default',''),...speakerList.map(v=>new Option(v,v)));
      selectBox.value=speakerList.includes(s.speaker)?s.speaker:'';
      s.speaker=selectBox.value
    }catch{ /* The operating system default works without enumeration. */ }
  }
  async function writeProfiles(items){
    await api('projects',{action:'profiles',kind:'voice',items});
    profiles=items;
    document.dispatchEvent(new Event('voiceprofileschange'))
  }
  async function displayProfiles(s,row){
    try {
      profiles ||= (await api('projects',{action:'profiles',kind:'voice'})).items||[];
      if(!row.isConnected||!profiles.length)return;
      const choices=identify(el('select'),'profile');
      choices.setAttribute('aria-label','Saved voice profiles');
      choices.add(new Option('Choose a saved profile',''));
      for(const p of profiles)choices.add(new Option(p.name,p.id));
      choices.value=profiles.find(p=>p.id===asset(s,'reference')?.id)?.id||'';
      choices.onchange=()=>{
        const choice=profiles?.find(p=>p.id===choices.value);
        setAsset(s,'reference',choice?{id:choice.id,name:choice.filename||choice.name}:null)
      };
      row.append(box('select',choices,glyph('down')));
      if(choices.value){
        const remove=action('','x',async()=>{
          try{
            await writeProfiles(profiles.filter(p=>p.id!==choices.value));
            setAsset(s,'reference',null);notice('Profile removed. The imported file stays in Inputs.')
          }catch(e){notice(e.message)}
        },'small');
        remove.title='Forget this saved profile';remove.setAttribute('aria-label',remove.title);
        row.append(remove)
      }
    }catch{row.textContent='Saved profiles unavailable.'}
  }
  function profilePanel(s){
    const choices=box('creativeProfiles');
    const name=identify(el('input'),'profileName');name.maxLength=45;name.placeholder='Profile name';
    name.setAttribute('aria-label','Profile name');
    const save=action('Save','save',async()=>{
      if(!s.authorized||!asset(s,'reference'))return notice('Add a reference and confirm permission first.');
      if(!name.value.trim())return notice('Name this voice profile.');
      try{
        profiles ||= (await api('projects',{action:'profiles',kind:'voice'})).items||[];
        const ref=asset(s,'reference');
        const existing=profiles.filter(p=>p.id!==ref.id);
        if(existing.some(p=>p.name===name.value.trim()))return notice('Choose a different profile name.');
        await writeProfiles([...existing,{id:ref.id,name:name.value.trim(),filename:ref.name}]);
        notice('Voice reference saved.');mount(s.model)
      }catch(e){notice(e.message)}
    });
    const group=box('creativeProfile',choices,source(s,'reference','Reference sample'),mic(s,'reference'),
      checkbox(s,'authorized','I have permission to use this voice.'),
      box('creativeProfiles',name,save),tip('A profile reuses an imported recording. Use 5–10 seconds of clean, isolated vocals. Seed-VC works best with singing.'));
    queueMicrotask(()=>displayProfiles(s,choices));
    return group
  }
  function audioPanel(panel,s){
    const op=s.operation;
    if(op==='speak'){
      const speaker=select(s,'speaker','System voice',[['','System default']]);
      panel.append(input(s,'prompt','Script','textarea',{maxLength:5000,placeholder:'Type or paste your narration…'}),
        speaker,input(s,'speed','Speaking rate · %','range',{min:60,max:180}),
        checkbox(s,'useProfile','Apply a saved voice reference',true));
      queueMicrotask(()=>loadVoices(s,speaker.querySelector('select')));
    }else{
      panel.append(source(s,'source',op==='convert'?'Isolated lead':'Recording or video'));
      if(op!=='stems')panel.append(mic(s,'source'))
    }
    if(profiled(s))panel.append(profilePanel(s));
    if(window.StudioKit&&['speak','convert'].includes(op))panel.append(action('Singer library','voice',()=>StudioKit.open('singers',{target:'narrate'}),'small'));
    if(op==='record')panel.append(tip('Record a take or extract the audio track from a video. Recording stops at 30 minutes.'));
    if(op==='clean')panel.append(input(s,'reduction','Noise reduction · dB','range',{min:1,max:35}),
      tip('A low cut, adaptive noise reduction and loudness normalization help bring speech forward.'));
    if(op==='captions')panel.append(
      select(s,'transcriber','Model',{whisper_tiny:'Whisper Tiny',whisper_base:'Whisper Base'}),
      select(s,'language','Spoken language',{auto:'Detect automatically',en:'English',zh:'Chinese',de:'German',es:'Spanish',
        fr:'French',it:'Italian',ja:'Japanese',ko:'Korean',pt:'Portuguese',ru:'Russian',ar:'Arabic',hi:'Hindi',nl:'Dutch'}),
      select(s,'translation','Subtitle language',{original:'Keep spoken language',english:'Translate to English'}),
      tip('Check the text and timing in the timeline before sharing. Download the SRT to keep captions separate.'));
    if(op==='stems')panel.append(select(s,'part','Stem to export',{vocals:'Vocals',instrumental:'Instrumental'}),
      tip('MDX separates one stereo stem at a time. Reuse settings and choose the other stem to export both.'))
  }

  function mount(k){
    const s=current(k);
    const p=box('fields creativePanel');
    p.append(select(s,'operation','Tool',Object.entries(modes[k]).map(([key,v])=>[key,v[0]]),()=>mode(s,s.operation)));
    if(k==='image')imagePanel(p,s);else audioPanel(p,s);
    const settings=identify(action('Manage models','sliders',()=>window.StudioModels.open(),'small'),'models');
    settings.hidden=true;p.append(settings);
    $('extra').replaceChildren(p)
  }


  function check(k){
    const s=current(k),a=state.available;
    const op=s.operation;
    const pack=({generate:s.checkpoint,inpaint:s.checkpoint,cutout:s.background,
      upscale:s.upscaler,captions:s.transcriber,stems:'mdx'})[op]||(profiled(s)?'voice':null);
    let hint='';
    if(k==='narrate'&&!a.narrate)hint='Install FFmpeg and FFprobe to work with audio.';
    else if(op==='speak'&&a.speech===false)hint='System voices require Windows or macOS.';
    else if(packs[pack]&&!a[pack])hint='Install '+packs[pack]+' in Settings to use this option.';
    const manage=get('models');if(manage)manage.hidden=!hint;
    if(get('operation'))get('operation').disabled=!!(recording||busy);
    $('warning').hidden=!hint;
    if($('warning').textContent!==hint)$('warning').textContent=hint;
    let text=k==='image'?'PNG · Pictures folder':op==='captions'?'SRT · Captions folder':'MP3 · Music folder';
    if(op==='generate'){
      const dims=s.checkpoint==='sdxl'?{square:'1024 × 1024',wide:'1344 × 768',tall:'768 × 1344'}:{square:'512 × 512',wide:'768 × 448',tall:'448 × 768'};
      text=dims[s.ratio]+' · PNG · Pictures folder'
    }
    if(busy)text='Importing local media…';
    if(recording)text='Stop recording to use this take.';
    $('info').textContent=text;
    return !busy&&!recording&&!hint
  }

  function drawStroke(canvas,stroke){
    const g=canvas.getContext('2d'),{width:w,height:h}=canvas;
    const points=stroke.points;if(!points?.length)return;
    g.lineJoin=g.lineCap='round';g.lineWidth=stroke.size*Math.min(w,h)/100;
    g.strokeStyle=g.fillStyle='#fff';
    g.beginPath();
    if(points.length===2){
      g.arc(points[0]*w,points[1]*h,g.lineWidth/2,0,Math.PI*2);g.fill()
    }else{
      g.moveTo(points[0]*w,points[1]*h);
      for(let i=2;i<points.length;i+=2)g.lineTo(points[i]*w,points[i+1]*h);
      g.stroke()
    }
  }
  function drawArea(screen,s){
    const stage=box('creativeCanvas');
    const image=new Image();
    image.alt='Picture to edit';stage.append(image);
    screen.append(stage);
    image.onload=()=>{
      if(!stage.isConnected)return;
      const w=image.naturalWidth,h=image.naturalHeight;
      const fit=()=>{
        if(!stage.isConnected){observer.disconnect();return}
        const scale=Math.min(screen.clientWidth/w,screen.clientHeight/h);
        stage.style.width=w*scale+'px';stage.style.height=h*scale+'px'
      };
      const observer=new ResizeObserver(fit);
      fit();imageObserver=observer;observer.observe(screen);
      if(s.operation!=='inpaint')return;
      const canvas=identify(el('canvas'),'mask');
      const scale=Math.min(1,1536/Math.max(w,h));
      canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
      canvas.setAttribute('aria-label','Paint the area to replace. Use the brush size slider to change its width.');
      stage.append(canvas);masks.set(s,canvas);
      const ctx=canvas.getContext('2d');
      const saved=asset(s,'mask');
      if(saved){
        const loaded=new Image();
        loaded.onload=()=>{
          ctx.drawImage(loaded,0,0,canvas.width,canvas.height);
          const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
          for(let i=0;i<pixels.data.length;i+=4)pixels.data[i+3]=pixels.data[i];
          ctx.putImageData(pixels,0,0);
          canvas.dataset.loaded='true';
          for(const stroke of s.strokes)drawStroke(canvas,stroke)
        };
        loaded.onerror=()=>notice('The saved mask moved. Clear it to start a fresh selection.');
        loaded.src=assetURL(saved)
      }else canvas.dataset.loaded='true';
      for(const stroke of s.strokes)drawStroke(canvas,stroke);
      let activeStroke=null;
      function draw(e){
        if(!activeStroke||activeStroke.id!==e.pointerId)return;
        const r=canvas.getBoundingClientRect();
        const scale=v=>Math.round(Math.max(0,Math.min(1,v))*10000)/10000;
        const x=scale((e.clientX-r.left)/r.width),y=scale((e.clientY-r.top)/r.height);
        const points=activeStroke.points;
        if(points.length>12000)return;
        points.push(x,y);
        drawStroke(canvas,{size:activeStroke.size,points:points.slice(-4)})
      }
      canvas.onpointerdown=e=>{
        if(!canvas.dataset.loaded||activeStroke)return;
        if(s.strokes.length>=150)return notice('Selection limit reached. Clear the mask or undo a stroke.');
        canvas.setPointerCapture(e.pointerId);
        activeStroke={id:e.pointerId,size:s.brush,points:[]};
        s.strokes.push(activeStroke);draw(e)
      };
      canvas.onpointermove=draw;
      canvas.onlostpointercapture=canvas.onpointercancel=()=>{activeStroke=null;persist()};
    };
    image.onerror=()=>notice('Cannot display this picture. Choose another image.');
    image.src=assetURL(asset(s))
  }

  function intro(k){
    imageObserver?.disconnect();
    const s=current(k),op=s.operation,screen=$('screen');
    const content={
      generate:['Start with a still','Describe a scene or choose a starter below to fill in a prompt. Use your finished picture in a video or as a 3D reference.'],
      inpaint:['Paint a selection','Brush over an object in the preview, then describe its replacement. Only the painted area will change.'],
      cutout:['Isolate the subject','Add an image with a clear foreground. Choose a uniform backdrop or use U²-Net for more complex edges.'],
      upscale:['Enlarge your picture','Choose 2× or 4×. A larger size preserves the original shape and transparency.'],
      speak:['Give the script a voice','Type a script and choose an installed system voice. Optionally use an authorized sample for a second pass with Seed-VC.'],
      record:['Capture a take','Record with the microphone or select a file. Play it here before saving to your Library.'],
      clean:['Bring speech forward','Use a light reduction first. Raising it too far can make voices sound metallic.'],
      captions:['Turn speech into subtitles','Create timed captions locally with Whisper. Export SRT or send the transcript to the timeline.'],
      stems:['Separate a performance','Start from a finished recording you have permission to use. Export the vocals or the instrumental.'],
      convert:['Use a saved voice','Combine an isolated vocal performance with a short, authorized voice sample.']
    };
    $('tag').textContent=modes[k][op][0];
    $('caption').textContent=content[op][1];
    const showSource=asset(s)&&!['generate','speak'].includes(op);
    if(k==='image'){
      if(showSource){drawArea(screen,s);return}
      const photo=el('img','hero');
      photo.src=op==='generate'?'/halo.jpg':op==='cutout'?'/bloom.jpg':'/pulse.jpg';photo.alt='Example picture';screen.append(photo)
    }else{
      if(showSource){
        const a=asset(s),isVideo=fileTypes.video.split(',').includes(extension(a))&&!a.name.startsWith('Recording-');
        if(!isVideo)soundArt(screen,2);
        const player=el(isVideo?'video':'audio');player.src=assetURL(a);player.controls=true;player.preload='metadata';
        player.onerror=()=>notice('This format cannot be previewed here. Try MP4, WAV or MP3.');
        screen.append(player);return
      }
      soundArt(screen,5)
    }
    const overlay=box('heroTitle',box('',el('h3','',content[op][0])));screen.append(overlay)
  }

  function shelf(k){
    const s=current(k);
    $('shelfSwitch').hidden=true;
    const list=$('strip');list.replaceChildren();
    if(k==='image'){
      const samples=['Astronaut on a volcanic ridge, an enormous sun on the horizon, 35mm film, warm atmospheric haze.',
        'A cherry red coupe on a wet city street at night, neon reflections, low perspective.',
        'Moonlight over a distant castle, dark pines, fog between rock spires, glowing windows.',
        'A Bengal tiger among tall grasses, golden backlighting, shallow depth of field, wildlife photograph.'];
      $('shelfTitle').textContent=s.operation==='generate'?'Prompt starters':'Try a sample';
      starters.forEach(([key,title],i)=>{
        const b=button('',async()=>{
          if(s.operation==='generate'){
            s.prompt=samples[i];get('prompt').value=s.prompt;get('prompt').focus();
            const hero=$('screen').querySelector('.hero');if(hero)hero.src='/'+key+'.jpg';persist()
          }else{
            try{
              const r=await fetch('/'+key+'.jpg');if(!r.ok)throw Error('Sample unavailable.');
              await importFile(s,'source',new File([await r.blob()],key+'.jpg',{type:'image/jpeg'}))
            }catch(e){notice(e.message)}
          }
        },'card');
        const img=el('img');img.src='/'+key+'.jpg';img.alt='';
        b.append(box('frame',img),el('strong','',title));list.append(b)
      })
    }else{
      $('shelfTitle').textContent='Audio tools';
      const options=[['speak','Narrate','voice'],['record','Record','volume'],['clean','Clean up','sliders'],
        ['captions','Captions','film'],['stems','Stems','music'],['convert','Profiles','reference']];
      for(const [key,name,symbol] of options.filter(([id])=>id!==s.operation).slice(0,4)){
        list.append(action(name,symbol,()=>mode(s,key),'related'))
      }
    }
  }

  async function payload(k){
    const s=clone(current(k));
    const op=s.operation;
    if(['generate','inpaint','speak'].includes(op)&&!s.prompt.trim()){
      get('prompt')?.focus();throw Error(op==='speak'?'Write a script first.':'Write a prompt first.')
    }
    if(!['generate','speak'].includes(op)&&!asset(s))throw Error('Choose a source file first.');
    if(profiled(s)&&(!asset(s,'reference')||!s.authorized))throw Error('Add an authorized reference and confirm permission.');
    if(op==='inpaint'){
      if(s.strokes.length){
        const canvas=masks.get(current(k));
        if(!canvas?.dataset.loaded)throw Error('Wait for the selection preview to load.');
        const bitmap=document.createElement('canvas');
        bitmap.width=canvas.width;bitmap.height=canvas.height;
        const ctx=bitmap.getContext('2d');ctx.fillStyle='#000';ctx.fillRect(0,0,bitmap.width,bitmap.height);
        ctx.drawImage(canvas,0,0);
        const data=await new Promise(resolve=>bitmap.toBlob(resolve,'image/png'));
        if(!data)throw Error('Unable to save selection. Try a smaller picture.');
        s.assets.mask=[await upload(new File([data],'selection.png',{type:'image/png'}))]
      }
      if(!asset(s,'mask'))throw Error('Paint the part of the picture you want to replace.')
    }
    if(op==='cutout')s.method=s.background;
    if(op==='upscale')s.method=s.upscaler;
    delete s.strokes;
    return s
  }
  function load(s){
    const k=s.model;
    if(!modes[k])return;
    const next={...defaults(k),...clone(s)};
    if(!Object.hasOwn(modes[k],next.operation))next.operation=defaults(k).operation;
    if(s.method&&s.operation==='upscale')next.upscaler=s.method;
    if(s.method&&s.operation==='cutout')next.background=s.method;
    next.authorized=false;
    if(['cutout','upscale'].includes(s.operation)&&s.method)next.prompt='';
    forms[k]=next;
    if(tool===k)refreshDraft(next)
  }
  function reset(k){
    stopRecording(true);forms[k]=defaults(k);refreshDraft(forms[k])
  }
  function addJob(j,k){
    const s=current(k);
    if(k==='image'&&s.operation==='generate')s.operation='inpaint';
    if(k==='narrate'&&s.operation==='speak')s.operation='captions';
    setAsset(s,'source',fromJob(j))
  }
  async function captions(j){
    const pre=el('pre','creativeTranscript','Opening transcript…');
    $('screen').append(pre);
    try{
      const r=await fetch('/media/'+j.id);if(!r.ok)throw Error('Open the captions folder to read this transcript.');
      const text=await r.text();if(!pre.isConnected)return;
      pre.textContent=text;
      const timeline=action('Add captions to timeline','film',()=>{
        try{
          switchTool('editor');
          const count=window.StudioEditor.addSRT(text);notice(count+' captions added to the timeline.')
        }catch(e){notice(e.message)}
      });
      $('nextSteps').prepend(timeline)
    }catch(e){pre.textContent=e.message}
  }
  function leave(){stopRecording()}
  return {mount,controls:check,label,payload,intro,shelf,reset,load,save:k=>clone(current(k)),addJob,captions,leave};
})();

