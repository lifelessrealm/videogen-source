'use strict';
// Studio kit edits ordinary drafts. It never submits a render or sends media to a provider.
window.StudioKit=(()=>{
 const tabs={templates:'Templates',brand:'Brand kits',cast:'Characters',singers:'Singers',lyrics:'Lyrics',enhance:'Enhance',history:'History',cuts:'Social cuts',broll:'B-roll'};
 const pic=/^[0-9a-f]{32}\.(png|jpe?g|webp)$/;
 const fileId=/^(?:[0-9a-f]{32}\.[a-z0-9]{2,4}|job\.[0-9a-f]{24})$/;
 const copy=o=>JSON.parse(JSON.stringify(o));
 const tip=s=>el('p','tip',s);
 const pane=(cls,...nodes)=>{const n=el('div',cls);n.append(...nodes);return n};
 const card=(...nodes)=>pane('kitCard',...nodes);
 const row=(...nodes)=>pane('kitLine',...nodes);
 const pair=(...nodes)=>pane('kitPair',...nodes);
 const field=(caption,control)=>{
   const node=el('label','kitField');node.append(el('span','',caption),control);
   control.setAttribute('aria-label',caption);return node
 };
 const buttonFor=(title,fn,primary=false)=>{
   const b=actionBtn(title,async()=>{
     if(b.disabled)return;
     b.disabled=true;
     try{await fn()}finally{b.disabled=false}
   },primary?'primary':'small');
   return b
 };
 const input=(title,value='',size=80,tag='input')=>{
   const n=fieldNode(tag,title,value);n.maxLength=size;return n
 };
 const select=(choices,value)=>{
   const n=el('select');
   for(const [id,title] of Object.entries(choices))n.add(new Option(title,id));
   if(value!=null&&Object.hasOwn(choices,value))n.value=value;
   return n
 };
 const number=(value,min,max,step=1)=>{
   const n=el('input');Object.assign(n,{type:'number',min,max,step,value});return n
 };
 const checkbox=text=>{
   const wrap=el('label','kitCheck'),control=el('input');control.type='checkbox';
   wrap.append(control,el('span','',text));return wrap
 };
 const picker=(title,accept)=>{
   const n=el('input');n.type='file';n.accept=accept;n.setAttribute('aria-label',title);return n
 };
 const check=()=>{if(sending||StudioEditor.isImporting())throw Error('Wait for the active import to finish.')};
 const close=()=>{if($('workDialog').open)$('workDialog').close()};
 const done=(message,focus)=>{controls();draftChanged();close();notice(message);focus?.focus()};
 const mediaPath=id=>{
   if(!fileId.test(id))throw Error('Choose the source file again.');
   return assetURL(id)
 };
 const saved=async(kind,items)=>{
   const r=await api('projects',{action:'profiles',kind,...(items?{items}:{})});
   if(!Array.isArray(r.items))throw Error('Could not read these profiles.');
   if(kind==='voice'&&items)document.dispatchEvent(new Event('voiceprofileschange'));
   return r.items
 };
 const profiles=()=>saved('voice');
 const jobs=()=>libraryJobs().filter(j=>j.status==='done');
 const forget=(kind,items,item,tab)=>{
   const b=buttonFor('Remove',async()=>{
     if(b.dataset.confirm!=='1'){
       b.dataset.confirm='1';b.textContent='Confirm removal';
       workMsg('Only the saved profile will be removed. Files and projects stay on disk.');return
     }
     await saved(kind,items.filter(i=>i!==item));open(tab)
   });
   b.title='Remove '+item.name;return b
 };
 const nameCheck=(items,name,existing)=>{
   if(!name)throw Error('Enter a name first.');
   if(items.some(i=>i!==existing&&i.name.toLowerCase()===name.toLowerCase()))throw Error('That name is already in use.')
 };
 function open(tab='templates',options={}){
   if(!Object.hasOwn(tabs,tab))tab='templates';
   return safeWork(async()=>{
     check();
     const body=workDialog('Studio kit','kit'),nav=pane('kitNav'),area=pane('kitSection');
     nav.setAttribute('aria-label','Studio kit tools');
     nav.setAttribute('role','group');
     for(const [key,title] of Object.entries(tabs)){
       const b=button(title,()=>open(key),'kitTab');
       b.setAttribute('aria-pressed',String(key===tab));b.dataset.kit=key;nav.append(b)
     }
     area.id='kit-'+tab;
     body.append(nav,area);$('workDialog').scrollTop=0;
     await ({templates,brand,cast,singers,lyrics,enhance,history,cuts,broll})[tab](area,options);
   })
 }
 function applyTimeline(draft,message){
   check();switchTool('editor');StudioEditor.applyDraft(draft);done(message+' Undo is available in the timeline.')
 }
 function attach(k,panel){
   if(!['music','voice'].includes(k)||panel.querySelector('.kitSingers'))return;
   const ref=attachments[k]?.reference;if(!ref)return;
   const choose=buttonFor('Saved singers',()=>open('singers',{target:k}));
   const save=buttonFor('Save sample',()=>{
     const sample=ref.items[0];
     if(!sample)throw Error('Add a singer sample first.');
     return open('singers',{sample,target:k})
   });
   const group=pane('kitSingers',choose,save);
   const box=ref.area?.closest('.asset');
   if(box)box.after(group);else panel.append(group);
   if(k==='voice'){
     const agreement=checkbox('I have permission to use this singer’s voice.');
     agreement.firstChild.id='voice-authorized';
     ref.agreement=agreement.firstChild;
     group.after(agreement);
     const format=select({mp3:'MP3 · 320 kbps',wav:'WAV · PCM 16-bit',flac:'FLAC · Lossless'});
     format.id='voice-format';drafts.voice.format=format;
     panel.append(field('Audio format',format));
     format.onchange=()=>{controls();draftChanged()};
     return {choose,save,agreement,format}
   }
 }
 function changed(spec){
   if(spec.agreement&&spec.approvedFile!==spec.items[0]){
     spec.approvedFile=spec.items[0];spec.agreement.checked=false
   }
 }
 function validate(k,s){
   if(k!=='voice')return;
   const ref=attachments.voice.reference;
   if(!ref.items[0])throw Error('Select a singer sample.');
   if(!ref.agreement?.checked||ref.approvedFile!==ref.items[0]){
     ref.agreement?.focus();throw Error('Confirm you have permission to use the selected voice.')
   }
   s.authorized=true;
 }
 function sendReference(k,role,item){
   check();switchTool(k);
   const ref=attachments[k]?.[role];
   if(!ref)throw Error('This tool does not have a compatible reference slot.');
   for(const a of ref.items)if(a.file)URL.revokeObjectURL(a.url);
   ref.items=[{id:item.id,name:item.name,url:mediaPath(item.id)}];redrawFiles(ref);changed(ref);
   if(ref.area.closest('details'))ref.area.closest('details').open=true;
   prev='';stage(null)
 }
 async function singers(area,{target='voice',sample}){
   const items=await profiles();if(!area.isConnected)return;
   const name=input('Singer name','',45),file=picker('Voice reference',fileTypes.audio);
   const permission=checkbox('I have permission to use this recording as a reusable voice reference.');
   const from=sample?tip('Selected recording · '+sample.name):field('Clean vocal sample',file);
   const save=buttonFor('Save singer',async()=>{
     if(!permission.firstChild.checked)throw Error('Confirm permission to save this voice reference.');
     const recording=sample||file.files[0];
     if(!recording)throw Error('Choose a recording first.');
     if(!sample&&(!recording.size||recording.size>100*1024**2||!fileTypes.audio.split(',').includes('.'+recording.name.split('.').pop().toLowerCase())))
       throw Error('Choose a supported audio file under 100 MB.');
     const n=name.value.trim();nameCheck(items,n);
     const ref=await saveImport(sample||{file:recording,name:recording.name});
     if(items.some(p=>p.id===ref.id))throw Error('That sample is already saved. Use Rename below.');
     await saved('voice',[{name:n,id:ref.id,filename:ref.name},...items]);await open('singers',{target})
   },true);
   area.append(groupTitle('Singer library','Save a clean 5–10 second sample. This reuses a recording without training a model.'),
     card(field('Profile name',name),from,permission,row(save)));
   if(!items.length)area.append(tip('You can also record a sample in Audio → Voice profile.'));
   for(const p of items){
     if(!fileId.test(p.id))continue;
     const audio=el('audio');audio.controls=true;audio.preload='none';audio.src=mediaPath(p.id);
     const use=k=>buttonFor(k==='narrate'?'Audio':k==='voice'?'Voice':'Music',()=>{
       check();
       const ref={name:p.filename||p.name,id:p.id};
       if(k==='narrate'){
         const s=StudioCreative.save('narrate');
         if(s.operation!=='speak')s.operation='convert';
         s.useProfile=true;s.assets.reference=[ref];delete s.authorized;
         switchTool('narrate');StudioCreative.load(s)
       }else sendReference(k,'reference',ref);
       done('Loaded '+p.name+'. Confirm permission before conversion.')
     },target===k);
     const title=groupTitle(p.name,p.filename||'Voice reference');
     const rename=buttonFor('Rename',()=>{
       const text=input('Singer name',p.name,45);
       title.replaceChildren(text,buttonFor('Save name',async()=>{
         const updated=text.value.trim();nameCheck(items,updated,p);
         await saved('voice',items.map(a=>a===p?{...p,name:updated}:a));open('singers',{target})
       }));text.focus()
     });
     area.append(card(row(title,rename,forget('voice',items,p,'singers')),audio,row(use('voice'),use('music'),use('narrate'))))
   }
 }
 async function imageImport(file,logo=false){
   if(!file.size||file.size>(logo?10:20)*1024**2||!fileTypes.image.split(',').includes('.'+file.name.split('.').pop().toLowerCase()))
     throw Error('Choose a PNG, JPEG or WebP up to '+(logo?10:20)+' MB.');
   const url=URL.createObjectURL(file),img=new Image();
   try{
     img.src=url;await img.decode();
     if(logo&&img.naturalHeight*img.naturalWidth>16000000)throw Error('Use a logo up to 16 megapixels.')
   }finally{URL.revokeObjectURL(url)}
   return saveImport({name:file.name,file})
 }
 async function cast(area,{editing=null}){
   const items=await saved('character');if(!area.isConnected)return;
   const current=items[editing],name=input('Character name',current?.name||'',60),
     description=input('Face, outfit, lighting, distinctive details…',current?.description||'',1000,'textarea'),
     image=picker('Optional reference image',fileTypes.image);
   const clear=checkbox('Remove existing reference picture');
   const save=buttonFor(current?'Update character':'Save character',async()=>{
     const n=name.value.trim(),desc=description.value.trim();nameCheck(items,n,current);
     if(!desc)throw Error('Describe this character first.');
     const asset=image.files[0]?await imageImport(image.files[0]):clear.firstChild.checked?null:current?.asset||null;
     const next={name:n,description:desc,asset};
     await saved('character',current?items.map(c=>c===current?next:c):[next,...items]);open('cast')
   },true);
   const form=card(field('Character name',name),field('Appearance',description),field('Reference image · Optional',image));
   if(current?.asset)form.append(clear);
   form.append(row(save));if(current)form.lastChild.append(buttonFor('Cancel edit',()=>open('cast')));
   area.append(groupTitle('Characters','Use pictures you have permission to use. Video loads the picture as a starting frame. Image uses the written details.'),form);
   for(const [index,c] of items.entries()){
     const head=row(groupTitle(c.name,c.description));
     if(c.asset&&fileId.test(c.asset.id)){
       const thumb=el('img');thumb.alt=c.name;thumb.src=mediaPath(c.asset.id);head.prepend(thumb)
     }
     const use=buttonFor('Apply to Video',async()=>{
       const prompt=joinPrompt(c.description,$('prompt').value);
       let picture;
       if(c.asset){
         const r=await fetch(mediaPath(c.asset.id));if(!r.ok)throw Error('Select the reference again.');
         const blob=await r.blob();picture=new File([blob],c.asset.name,{type:blob.type});
       }
       if(!use.isConnected)return;
       check();switchTool('video');$('prompt').value=prompt;
       if(picture)imageFile(picture);
       done('Character added to Video.',$('prompt'))
     },true);
     const actions=row(use,buttonFor('Image',()=>openImage('generate',null,c.description,true)));
     if(c.asset)actions.append(buttonFor('Recast',()=>{
       sendReference('reference','reference',c.asset);done('Character picture loaded as the new person in Recast.')
     }));
     actions.append(buttonFor('Edit',()=>open('cast',{editing:index})),forget('character',items,c,'cast'));
     area.append(card(head,actions))
   }
 }
 function joinPrompt(...parts){
   const value=[...new Set(parts.flatMap(v=>String(v||'').trim().split('\n')).filter(Boolean))].join('\n');
   if(value.length>2400)throw Error('Shorten the prompt to 2,400 characters.');return value
 }
 async function brand(area,{editing=0}){
   const [items,fonts]=await Promise.all([saved('brand'),StudioEditor.assistantFonts()]);if(!area.isConnected)return;
   const current=items[editing],draft=StudioEditor.save();
   const name=input('Kit name',current?.name||'',60);
   const font=select(Object.fromEntries(fonts.map(f=>[f.key,f.name])),current?.font||'Arial');
   const tint=(value)=>{const c=el('input');c.type='color';c.value=value;return c};
   const color=tint(current?.color||'#ffac75'),stroke=tint(current?.stroke||'#120d1a');
   const upload=picker('Logo',fileTypes.image);
   const corner=select({tr:'Top right',tl:'Top left',br:'Bottom right',bl:'Bottom left'},current?.logo?.corner);
   const width=number(current?.logo?.width||14,4,35),opacity=number(current?.logo?.opacity||100,5,100);
   const forgetLogo=checkbox('Remove saved logo');
   const mark=el('img'),text=el('strong','','Stories in motion'),preview=pane('kitPreview',text,mark);
   mark.alt='Logo preview';mark.hidden=true;
   const title=input('Optional opening title','',200);
   const show=()=>{
     text.textContent=title.value||name.value||'Stories in motion';text.style.fontFamily=StudioEditor.previewFont(font.value);
     text.style.color=color.value;text.style.webkitTextStroke='1px '+stroke.value;
     mark.style.width=width.value+'%';mark.style.opacity=opacity.value/100;mark.dataset.corner=corner.value;
     mark.hidden=!mark.hasAttribute('src')||forgetLogo.firstChild.checked
   };
   for(const c of [title,name,font,color,stroke,corner,width,opacity,forgetLogo])c.oninput=show;
   if(current?.logo&&pic.test(current.logo.id))mark.src=mediaPath(current.logo.id);
   upload.onchange=()=>{
     const f=upload.files[0];if(!f)return;
     if(f.size>10*1024**2){upload.value='';return workMsg('Use a logo under 10 MB.')}
     const reader=new FileReader();
     reader.onload=()=>{if(f===upload.files[0]){mark.src=reader.result;forgetLogo.firstChild.checked=false;show()}};
     reader.readAsDataURL(f)
   };
   let cachedFile,cachedLogo;
   const read=async()=>{
     const kit={name:name.value.trim(),font:font.value,color:color.value,stroke:stroke.value};
     const f=upload.files[0];let asset=current?.logo;
     if(!forgetLogo.firstChild.checked&&(f||asset)){
       if(!width.checkValidity()||!opacity.checkValidity()||!width.value||!opacity.value)throw Error('Use a width of 4–35% and opacity of 5–100%.');
       if(f){if(cachedFile!==f){cachedLogo=await imageImport(f,true);cachedFile=f}asset=cachedLogo}
       if(!pic.test(asset.id))throw Error('Choose a new logo file.');
       kit.logo={id:asset.id,name:asset.name,corner:corner.value,width:+width.value,opacity:+opacity.value}
     }
     return kit
   };
   const save=buttonFor(current?'Update kit':'Save kit',async()=>{
     const kit=await read();nameCheck(items,kit.name,current);
     await saved('brand',current?items.map(v=>v===current?kit:v):[kit,...items]);open('brand',{editing:current?editing:0})
   });
   const apply=buttonFor('Apply to timeline',async()=>{
     const kit=await read();if(!apply.isConnected)return;
     if(JSON.stringify(StudioEditor.save())!==JSON.stringify(draft))throw Error('The timeline changed. Reopen your kit first.');
     const next=copy(draft),value=title.value.trim();
     if(value&&next.captions.length>=2000)throw Error('The timeline already has 2,000 captions.');
     if(value)next.captions.push({text:value,style:'title',at:0,seconds:Math.min(3,StudioEditor.draftLayout(next).duration||3),animation:'fade'});
     if(!next.captions.length&&!kit.logo&&!next.logo)throw Error('Add an opening title or logo first.');
     for(const c of next.captions)Object.assign(c,{font:kit.font,color:kit.color,stroke:kit.stroke});
     if(kit.logo)next.logo=kit.logo;else delete next.logo;
     applyTimeline(next,'Brand styling applied.')
   },true);
   const collection=row(...items.map((kit,index)=>{
     const b=buttonFor(kit.name,()=>open('brand',{editing:index}));b.setAttribute('aria-pressed',String(index===editing));return b
   }),buttonFor('+ New kit',()=>open('brand',{editing:-1})));
   const form=card(preview,pair(field('Kit name',name),field('Caption font',font)),pair(field('Text',color),field('Outline',stroke)),
     field('Logo · PNG, JPEG or WebP',upload),row(field('Position',corner),field('Width %',width),field('Opacity %',opacity)));
   if(current?.logo)form.append(forgetLogo);
   const actions=row(save,apply);
   if(current)actions.append(forget('brand',items,current,'brand'));
   area.append(groupTitle('Brand kits','Apply font and colors to all timeline titles and captions. Your selected logo replaces the current watermark.'),collection,form,
      field('Opening title · Optional',title),actions);
   if(draft.logo)area.append(buttonFor('Remove timeline logo',()=>{const next=StudioEditor.save();delete next.logo;applyTimeline(next,'Logo removed.')}));
   show()
 }
 const templateList=[
   ['pulse','Product reveal','tall','A limited edition amber perfume bottle on a dark mirror. Keep the bottle design consistent across shots.',[
     ['Macro','Amber drops slide down the glass.'],['Slow orbit','Light moves across the fluted cap.'],['Pull back','The complete bottle stands over a warm reflection.']]],
   ['abyss','Nature short','wide','A translucent jellyfish in deep blue water, filmed as a nature documentary.',[
     ['Wide establishing view','A shaft of light reveals a drifting bloom.'],['Close tracking','Follow one jellyfish toward the surface.'],['Insert','Its fine tendrils catch the light.'],['Wide pullback','The bloom disappears into the blue.']]],
   ['halo','Travel teaser','tall','A sunrise walk through wind-sculpted desert dunes with a distant solitary hiker.',[
     ['Low tracking','Footprints curve over the sand.'],['Aerial reveal','The hiker reaches the crest as the sun rises.']]],
   ['bloom','Loop study','square','A violet flower on a plum background. Fixed camera and seamless soft light.',[
     ['Locked frame','Glossy petals open around a golden center.'],['Locked frame','The petals gently fold back to the starting pose.']]]
 ];
 function templates(area){
   area.append(groupTitle('Start a new project','Create a named copy with a fresh video prompt, storyboard and export shape. Your other tool drafts and timeline stay in the copy. No render starts.'));
   const list=pane('kitGrid');
   for(const [image,title,shape,prompt,shots] of templateList){
     const img=el('img');img.src='/'+image+'.jpg';img.alt='';
     const seconds=shots.length*5,format=({tall:'9:16',wide:'16:9',square:'1:1'})[shape];
     const b=buttonFor('Create project',()=>projectAction(async()=>{
       check();await saveBeforeClose();const d=await snapshot();if(!b.isConnected)return;
       Object.assign(d.video,{prompt,shots:shots.map(s=>s.join('. ')).join('\n'),duration:String(seconds),ratio:shape,
         quality:'draft',seed:'',reuse:null,negative:'',exportSize:'hd',camera:'auto',lens:'auto',continuity:'cut'});
       delete d.video.asset;
       d.tool='video';d.board={script:prompt,shots:shots.map(([camera,text])=>({camera,text}))};
       Object.assign(d.editor,{ratio:shape,fit:'fill',preset:shape==='tall'?'reels':shape==='wide'?'youtube':'square',export:'hd'});
       const {project}=await api('projects',{action:'create',name:title,draft:d});
       if(b.isConnected)await restoreProject(project.id)
     }));
     list.append(card(img,groupTitle(title,format+' · '+seconds+' seconds · '+shots.length+' shots'),tip(prompt),b))
   }
   area.append(list)
 }
 const light={'':'As written',dawn:'Soft sunrise side light, gentle shadows and warm highlights.',night:'Cool night tones with a practical light separating the subject from the background.',studio:'A broad soft key light reveals texture against a clean background.',noir:'High contrast side lighting cuts across the scene, with deep shadows.'};
 const texture={'':'As written',film:'Natural film grain and restrained colors.',clean:'Precise edges and true-to-life texture.',mini:'Handmade miniature set with visible tactile surfaces.',doc:'Documentary realism with natural, unposed movement.'};
 function enhance(area,{target='video'}){
   const video=target!=='image',t=VideoTuning.read(),s=StudioCreative.save('image');
   const original=video?$('prompt').value:s.prompt;
   const subject=input('Subject and action',original,2400,'textarea'),movement=input('What changes in the shot?','',300);
   const lighting=select(light,'dawn'),finish=select(texture,'film');
   const camera=select({auto:'As written',locked:'Locked frame',push:'Push in',pull:'Pull back',panleft:'Pan left',panright:'Pan right',rise:'Rise',orbit:'Orbit',track:'Tracking',aerial:'Aerial',handheld:'Handheld'},t.camera);
   const lens=select({auto:'As written',wide:'18 mm · Wide',normal:'35 mm · Natural',portrait:'85 mm · Portrait',macro:'100 mm · Macro'},t.lens);
   const review=input('Enhanced prompt','',2400,'textarea');
   const rebuild=()=>{
     review.value=[subject.value.trim(),movement.value.trim(),light[lighting.value],texture[finish.value]].filter((v,i,a)=>v&&a.indexOf(v)===i&&!a.slice(0,i).some(t=>t.includes(v))).join('\n');
     workMsg(review.value.length+' / 2400 characters')
   };
   for(const node of [subject,movement,lighting,finish])node.oninput=rebuild;
   review.oninput=()=>workMsg(review.value.length+' / 2400 characters');
   const apply=buttonFor('Apply to '+(video?'Video':'Image'),()=>{
     check();const value=review.value.trim();
     if(!value||!subject.value.trim()||value.length>2400)throw Error('Add a subject and keep the prompt within 2,400 characters.');
     if(!video)return openImage('generate',null,value);
     switchTool('video');$('prompt').value=value;
     VideoTuning.load({...t,camera:camera.value,lens:lens.value});
     done('Prompt updated. Review your scene before rendering.',$('prompt'))
   },true);
   area.append(groupTitle('Prompt workshop','Shape the scene locally. Edit the proposed wording below before applying it.'),
     field('Subject and setting',subject),field('Action or ending · Optional',movement),pair(field('Lighting',lighting),field('Finish',finish)));
   if(video)area.append(pair(field('Camera control',camera),field('Lens control',lens)),tip('These update the camera and lens controls in Video. They are applied at render time.'));
   area.append(field('Review prompt',review),row(apply,buttonFor('Reset',()=>open('enhance',{target}))));rebuild()
 }
 function openImage(operation,j,prompt='',append=false){
   check();
   const s=StudioCreative.save('image');s.operation=operation;
   if(prompt)s.prompt=append?joinPrompt(prompt,s.prompt):prompt;
   if(j){s.assets={source:[{id:'job.'+j.id,name:j.file}]};s.strokes=[]}
   if(operation==='upscale')s.upscaler=state.available.realesrgan?'realesrgan':'lanczos';
   if(operation==='cutout')s.background=state.available.u2netp?'u2netp':'color';
   switchTool('image');StudioCreative.load(s);
   done('Review the Image settings before generating.',$('creative-prompt'))
 }
 function output(j,add){
   if(j.status!=='done')return;
   const ext=fileExt(j);
   if(ext==='png'){
     add('image','Remove background',()=>safeWork(()=>openImage('cutout',j)));
     add('edit','Upscale image',()=>safeWork(()=>openImage('upscale',j)))
   }
   if(ext==='mp4')add('timeline','Social cut',()=>open('cuts',{jobId:j.id}));
   if(['mp3','wav','flac'].includes(ext))add('voice','Save as singer',()=>open('singers',{sample:fromJob(j)}))
 }
 function history(area){
   const search=input('Search prompts and files'),filter=select({all:'All tools',...labels}),list=pane('kitList');
   const records=libraryJobs().filter(j=>j.settings?.model&&!live(j));
   const draw=()=>{
     const text=search.value.toLowerCase();
     const found=records.filter(j=>(filter.value==='all'||j.settings.model===filter.value)&&[j.file,j.settings.prompt,j.settings.seed].join(' ').toLowerCase().includes(text));
     list.replaceChildren();if(!found.length)list.append(tip('No matching generations. Try another prompt or tool.'));
     const more=()=>{
       const start=list.children.length;
       for(const j of found.slice(start,start+20)){
         const s=j.settings,modelName=labels[s.model]||s.model;
         const details=[modelName,j.status,s.seed!=null?'Seed '+s.seed:'',j.file].filter(Boolean).join(' · ');
         const heading=row(groupTitle((s.prompt||j.file).slice(0,210),details));
         if(j.thumb){const img=el('img');img.loading='lazy';img.src='/poster/'+j.id;img.alt='';heading.prepend(img)}
         const actions=row(buttonFor('Reuse settings',async()=>{
           check();if(!libraryJobs().some(i=>i.id===j.id))throw Error('This item is no longer in your Library.');
           active=j.id;await reuseJob();active=null;prev='';paint();done('Loaded generation settings and references.')
         }));
         if(['wan','h3','image'].includes(s.model)&&s.prompt)actions.append(buttonFor('Prompt only',()=>{
           check();switchTool('video');$('prompt').value=s.prompt;done('Prompt copied. Your other settings are unchanged.',$('prompt'))
         }));
         output(j,(_,title,fn)=>actions.append(buttonFor(title,fn)));
         list.append(card(heading,actions))
       }
       if(found.length>start+20){const b=buttonFor('Show more',()=>{b.remove();more()});list.append(b)}
     };
     more()
   };
   search.oninput=filter.onchange=draw;
   area.append(groupTitle('Generation history','Reopen complete settings or copy just a prompt. Items in Trash are excluded.'),pair(search,field('Tool',filter)),list);draw()
 }
 function clipWindow(item,left,seconds){
   const c=copy(item);
   c.trim=+(Number(c.trim||0)+left*(c.speed||1)).toFixed(4);
   if(c.keyframes?.length&&(left||seconds<item.seconds)){
     const from=left*100/item.seconds,to=Math.min(100,(left+seconds)*100/item.seconds);
     const points=[from,...item.keyframes.map(p=>p.at).filter(t=>t>from&&t<to),to];
     c.keyframes=points.map((at,i)=>{
       const v=StudioEditor.motionAt(item,at);
       return {at:i===points.length-1?100:(at-from)*100/(to-from),x:v.x,y:v.y,zoom:v.zoom}
     })
   }
   c.seconds=+seconds.toFixed(5);
   if(left>0)c.fadeIn=0;
   if(left+seconds<item.seconds)c.fadeOut=0;
   return c
 }
 function trimTimeline(draft,start,span){
   const layout=StudioEditor.draftLayout(draft),end=Math.min(layout.duration,start+span);
   const next=copy(draft);next.assets.visuals=[];
   for(const {at,item,length} of layout.spans){
     const first=Math.max(start,at),size=Math.min(at+length,end)-first;
     if(size<=0.00001)continue;
     if(size<.1)throw Error('Move the cut slightly. Each visible clip needs at least 0.1 seconds.');
     next.assets.visuals.push(clipWindow(item,first-at,size))
   }
   if(!next.assets.visuals.length)throw Error('Select a range inside the source.');
   const actual=StudioEditor.draftLayout(next).duration;
   if(Math.abs(actual-(end-start))>1/layout.fps+.0001)throw Error('Move the cut outside the transition, or use a rendered clip.');
   const crop=(items,audio)=>items.flatMap(item=>{
     const left=Math.max(start,item.at),seconds=Math.min(item.at+item.seconds,end,start+actual)-left;
     if(seconds<(audio?.1:.05))return [];
     const out=audio?clipWindow(item,left-item.at,seconds):{...item,seconds};
     if(!audio&&item.karaoke)out.karaoke=StudioEditor.lyricRange(item,left-item.at,seconds);
     return [{...out,at:left-start}]
   });
   next.assets.sound=crop(draft.assets.sound,true);next.captions=crop(draft.captions,false);
   return next
 }
 function cuts(area,{jobId}){
   const timeline=StudioEditor.save(),existing=StudioEditor.draftLayout(timeline).duration;
   const sources=jobs().filter(j=>fileExt(j)==='mp4'&&(j.media?.duration||j.settings.duration)>0);
   const choices=Object.fromEntries(sources.map(j=>[j.id,j.file]));
   if(existing)choices.timeline='Current timeline';
   area.append(groupTitle('Social cuts','Set the in point, length and shape. This replaces the timeline with an editable cut. The original media stays intact.'));
   if(!existing&&!sources.length){
     area.append(tip('Import a clip into the timeline, or finish a video render first.'),buttonFor('Open timeline',()=>{close();switchTool('editor')}));return
   }
   const source=select(choices,jobId||(existing?'timeline':sources[0].id));
   const shape=select({reels:'Reels / TikTok · 9:16',shorts:'Shorts · 9:16',square:'Square · 1:1',youtube:'YouTube · 16:9'});
   const fit=select({fill:'Fill · Center crop',fit:'Fit · Preserve edges'});
   const start=number(0,0,1800,.01),duration=number(15,.1,1800,.01),summary=tip('');
   const selected=()=>sources.find(j=>j.id===source.value);
   const length=()=>selected()?(selected().media?.duration||selected().settings.duration):existing;
   const describe=()=>{
     const max=length();
     summary.textContent=max.toFixed(2)+' s available · '+Math.max(0,Math.min(max-Number(start.value),Number(duration.value))).toFixed(2)+' s selected · 1080p MP4'
   };
   source.onchange=()=>{start.value=0;duration.value=+Math.min(15,length()).toFixed(2);describe()};
   start.oninput=duration.oninput=describe;source.onchange();
   const choicesRow=row(...[6,15,30,60].map(s=>buttonFor(s+' s',()=>{duration.value=s;describe()})));
   const title=input('Opening title','',150);
   const apply=buttonFor('Create timeline cut',()=>{
     if(!start.value||!duration.value||!start.checkValidity()||!duration.checkValidity()||+start.value>=length())throw Error('Choose a valid range within the source.');
     if(JSON.stringify(timeline)!==JSON.stringify(StudioEditor.save()))throw Error('Your timeline changed. Review the cut again.');
     const job=selected();
     if(job&&!jobs().some(j=>j.id===job.id))throw Error('Select a completed video.');
     const original=job?{...timeline,assets:{visuals:[{id:'job.'+job.id,name:job.file,seconds:length()}],sound:[]},captions:[],
       muted:false,masterVolume:100,transition:'cut'}:timeline;
     const s=trimTimeline(original,+start.value,+duration.value);
     s.fit=fit.value;s.preset=shape.value;s.export='hd';
     s.ratio=shape.value==='youtube'?'wide':shape.value==='square'?'square':'tall';
     if(title.value.trim()){
       if(s.captions.length>=2000)throw Error('The timeline already has 2,000 captions.');
       s.captions.unshift({at:0,seconds:Math.min(2,StudioEditor.draftLayout(s).duration),style:'title',animation:'rise',text:title.value.trim()})
     }
     applyTimeline(s,'Social cut ready for review.')
   },true);
   area.append(card(field('Video source',source),pair(field('Publish to',shape),field('Framing',fit)),pair(field('Start · seconds',start),
     field('Length · seconds',duration)),choicesRow,summary),field('Opening title · Optional',title),apply)
 }
 function broll(area){
   const timeline=StudioEditor.save();
   const script=input('Paste a script or describe the main scene',boardData.script||timeline.captions.map(c=>c.text).join('\n').slice(0,14000)||$('prompt').value,15000,'textarea');
   const list=pane('kitList'),visuals=jobs().filter(j=>['mp4','png'].includes(fileExt(j)));
   const ideas=[
     ['Wide establishing view','Show where this happens, with motion in the foreground.'],
     ['Macro insert','Focus on one tactile detail or object in use.'],
     ['Tracking shot','Follow the subject from the side as the scene changes.'],
     ['Reaction shot','Show the immediate effect of the action through a close detail.']
   ];
   const ignore=new Set('this that what with from into the these have there then when over through where scene shot close will'.split(' '));
   const terms=value=>new Set((value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[])
     .filter(w=>w.length>1&&!ignore.has(w)&&!(/^\d+$/.test(w))));
   const index=visuals.map(job=>({job,tags:terms([job.settings.prompt,job.file,job.settings.shots].join(' '))}));
   const build=()=>{
     const lines=script.value.split(/[\n.!?。！？]+/).map(x=>x.trim()).filter(Boolean);
     if(!lines.length)throw Error('Add a script or scene first.');
     const shots=Array.from({length:Math.max(3,Math.min(12,lines.length))},(_,i)=>{
       const [camera,direction]=ideas[i%ideas.length];
       const excerpt=lines[Math.floor(i*lines.length/Math.max(3,Math.min(12,lines.length)))].slice(0,750);
       return {camera,text:excerpt+'. '+direction}
     });
     list.replaceChildren(tip('Local suggestions from your text. Edit any shot, generate it separately, or append a matching Library visual.'));
     for(const shot of shots){
       const text=input('Shot direction',shot.text,1000,'textarea');text.oninput=()=>shot.text=text.value;
       const prompt=()=>joinPrompt(shot.camera+'.',text.value);
       const actions=row(buttonFor('Video',()=>{
         check();switchTool('video');$('prompt').value=prompt();$('duration').value='5';$('shots').value='';setFrame();
         VideoTuning.load({...VideoTuning.read(),camera:'auto'});done('Five-second prompt ready. Review Video before rendering.',$('prompt'))
       }),buttonFor('Image',()=>openImage('generate',null,prompt())),buttonFor('Add to storyboard',()=>{
         if(boardData.shots.length>=60||!shot.text.trim())throw Error('Use up to 60 complete shots.');
         boardData.shots.push({...shot});draftChanged();workMsg('Shot added. Your storyboard has '+boardData.shots.length+' shots.')
       }));
       const item=card(el('strong','',shot.camera),text,actions);
       if(visuals.length){
         const source=select({}),duration=number(4,.1,30,.1),details=tip('');
         const match=()=>{
           const words=[...terms(text.value)];
           const sorted=index.map(({job,tags})=>({job,common:words.filter(w=>tags.has(w))}))
             .sort((a,b)=>b.common.length-a.common.length);
           source.replaceChildren(...sorted.slice(0,60).map(({job})=>new Option(job.file,job.id)));
           source.onchange=()=>{
             const {job,common}=sorted.find(v=>v.job.id===source.value);
             const seconds=job.media?.duration||job.settings.duration;
             details.textContent=(common.length?'Matched '+common.slice(0,4).join(', '):'No matching keywords · Pick a Library visual')+
               (fileExt(job)==='mp4'&&seconds?' · '+(+seconds).toFixed(1)+' s available':'')
           };
           source.onchange()
         };
         match();text.onchange=match;
         item.append(row(field('Library visual',source),field('Seconds',duration)),details,buttonFor('Append muted shot',()=>{
           const job=visuals.find(j=>j.id===source.value);
           const draft=StudioEditor.save();
           if(draft.assets.visuals.length>=24)throw Error('This timeline already has 24 visual clips.');
           if(!job||!jobs().some(j=>j.id===job.id))throw Error('Choose another clip.');
           if(!duration.value||!duration.checkValidity())throw Error('Choose a duration from 0.1 to 30 seconds.');
           const still=fileExt(job)==='png';
           const seconds=Math.min(+duration.value,still?30:job.media?.duration||job.settings.duration||4);
           draft.assets.visuals.push({id:'job.'+job.id,name:job.file,muted:true,seconds,
             ...(still?{keyframes:StudioEditor.motionPreset('push',115).keyframes}:{})});
           if(StudioEditor.draftLayout(draft).duration>1800)throw Error('Keep your timeline under 30 minutes.');
           applyTimeline(draft,'Muted B-roll added at the end.')
         }))
       }
       list.append(item)
     }
   };
   area.append(groupTitle('B-roll planner','Turn a script or timeline captions into up to twelve supporting shots. Video replaces the current prompt and clears its starting frame.'),
     field('Script or scene',script),row(buttonFor('Suggest shots',build,true),buttonFor('Open storyboard',()=>{switchTool('video');storyboard()})),list);
   if(script.value.trim())build()
 }
 // Each lyric cue stores fractions of its duration. Scaling a line then preserves word spacing.
 function lyricLines(text){
   return text.split(/\r?\n/).map(s=>s.replace(/^\s*\[[^\]]+\]\s*/,'').trim())
     .filter(Boolean).map(s=>s.split(/\s+/))
 }
 function lyricCue(words,at,seconds,starts){
   const text=words.join(' ');
   if(text.length>500||words.length>64)throw Error('Break long lyric lines into shorter phrases of up to 64 words and 500 characters.');
   if(!Number.isFinite(at)||at<0||!Number.isFinite(seconds)||seconds<.05)throw Error('Choose a longer interval for these lyrics.');
   return {text,at,seconds,style:'subtitle',animation:'none',karaoke:starts.map(t=>Math.max(0,Math.min(1,(t-at)/seconds))),
     color:'#ffb169',waitingColor:'#ffffff',outline:4,bold:true,y:80,x:50}
 }
 function estimatedLyrics(lines,start,end){
   const n=lines.flat().length;
   if(!n||start>=end)throw Error('Enter lyric lines and a valid start and end time.');
   const step=(end-start)/n;
   let cursor=0;
   return lines.map(words=>{
     const at=start+step*cursor;
     cursor+=words.length;
     return lyricCue(words,at,step*words.length,words.map((_,i)=>at+step*i))
   })
 }
 function measuredLyrics(words,lines,duration){
   if(!words.length||words.some((w,i)=>!w.text.trim()||/\s/.test(w.text.trim())||
     !Number.isFinite(w.at)||w.at<0||w.at>=duration||i&&w.at<=words[i-1].at))
     throw Error('Use a one-word SRT track from this timeline. Review the word starts for overlaps or missing timing.');
   const normalize=w=>w.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
   if(lines.length){
     const typed=lines.flat();
     const difference=typed.findIndex((w,i)=>!words[i]||normalize(w)!==normalize(words[i].text));
     if(typed.length!==words.length||difference!==-1)
       throw Error('Lyrics differ at word '+((difference!==-1?difference:typed.length)+1)+'. Edit the lyrics or use the recognized words below.');
   }else{
     let line=[];
     words.forEach((w,i)=>{
       line.push(w.text.trim());
       if(line.length===6||/[.!?。？！]$/.test(w.text)||i===words.length-1||words[i+1].at-w.at-w.seconds>.6){
         lines.push(line);line=[]
       }
     })
   }
   let i=0;
   return lines.map(line=>{
     const slice=words.slice(i,i+line.length),first=slice[0],last=slice.at(-1);
     i+=line.length;
     const end=Math.min(duration,last.at+last.seconds,words[i]?.at??duration);
     return lyricCue(line,first.at,end-first.at,slice.map(w=>w.at))
   })
 }
 function lyrics(area){
   const draft=StudioEditor.save(),duration=StudioEditor.draftLayout(draft).duration;
   area.append(groupTitle('Lyrics & karaoke','Highlight words as the performance unfolds. Timings and captions remain editable on your timeline.'));
   if(!duration){
     area.append(tip('Add a photo or video to the timeline first. Add the song as a sound layer, or use a video that already includes vocals.'),
       buttonFor('Open timeline',()=>{close();switchTool('editor')}));return
   }
   const text=input('Paste lyrics you have permission to use','',12000,'textarea');
   const source=row(),status=tip('Section labels such as [Chorus] are skipped. Leave lyrics blank to use the recognized words.');
   // Prefer the exact take on the timeline, even after edits to the Music draft.
   const musicJobs=new Map(jobs().filter(j=>j.settings?.model==='music').map(j=>['job.'+j.id,j]));
   const options=[];
   const offer=(name,value)=>{
     if(typeof value==='string'&&lyricLines(value).length&&!options.some(o=>o.value===value))options.push({name,value})
   };
   for(const item of draft.assets.sound){
     const job=musicJobs.get(item.id);
     if(job)offer(item.name,StudioMusic.words(job.settings))
   }
   if(drafts.music)offer('Current Music draft',StudioMusic.words());
   if(options.length){
     const chosen=select(Object.fromEntries(options.map((o,i)=>[i,o.name])));
     if(options.length>1)source.append(field('Lyrics from',chosen));
     source.append(buttonFor('Use Music lyrics',()=>{
       const value=options[+chosen.value].value;
       if(value.length>text.maxLength)throw Error('Shorten the lyrics in Music before copying them.');
       text.value=value;invalidate()
     }))
   }
   const start=number(0,0,1800,.01),end=number(+duration.toFixed(2),0,1800,.01);
   const mode=select({sync:'Word timings · Local Whisper or SRT',estimate:'Estimate · Evenly spaced words'});
   const controls=pane('kitList'),review=pane('kitList');
   let detected=[],proposed=null;
   function invalidate(){proposed=null;review.replaceChildren();workMsg('')}
   text.oninput=start.oninput=end.oninput=invalidate;
   const verify=()=>{
     if(JSON.stringify(StudioEditor.save())!==JSON.stringify(draft))throw Error('The timeline changed. Reopen Lyrics to review it again.')
   };
   function preview(cues,isEstimate){
     invalidate();
     if(!cues.length||draft.captions.length+cues.length>2000)throw Error('Keep the timeline within 2,000 captions.');
     proposed=cues;
     const message=isEstimate?'Estimated timing only. Each word gets equal time. No audio was analyzed.':
       'Highlights follow the supplied word starts. Check them against the performance, especially during singing.';
     const rows=pane('kitTimings');
     const marker=el('input');marker.type='color';marker.value='#ffb169';
     for(const cue of cues){
       const line=el('div','kitTime');
       const seconds=el('time','',cue.at.toFixed(2)+' s');
       const words=el('span');
       cue.text.split(' ').forEach((word,i)=>{
         const token=el('span','',word+' ');
         token.title=(cue.at+cue.karaoke[i]*cue.seconds).toFixed(3)+' seconds';words.append(token)
       });
       line.append(seconds,words);rows.append(line)
     }
     const apply=buttonFor('Add karaoke captions',()=>{
       verify();
       if(!proposed)throw Error('Preview the lyrics again before applying them.');
       const next=copy(draft);
       next.captions.push(...proposed.map(c=>({...c,color:marker.value})));
       applyTimeline(next,cues.length+' karaoke lines added.')
     },true);
     review.append(groupTitle(cues.length+' lines · '+(isEstimate?'Estimated':'Word timing'),message),
       rows,row(field('Sung words',marker),apply),tip('Existing captions stay in place. Hover over a word to check its start time.'));
     review.scrollIntoView({block:'nearest'})
   }
   function align(recognizedOnly=false){
     invalidate();verify();
     preview(measuredLyrics(detected,recognizedOnly?[]:lyricLines(text.value),duration),false)
   }
   const receive=cues=>{
     detected=cues;invalidate();
     controls.querySelector('.kitReviewOptions')?.remove();
     controls.append(pane('kitLine kitReviewOptions',
       buttonFor('Match my lyrics',()=>align()),buttonFor('Use recognized words',()=>align(true))));
     try{align()}catch(e){workMsg(e.message)}
   };
   const rebuild=()=>{
     invalidate();controls.replaceChildren();
     if(mode.value==='estimate'){
       status.textContent='Paste your own lyrics, one line per caption. This guide divides the time equally among words and does not analyze vocals.';
       controls.append(pair(field('First line starts · s',start),field('Last line ends · s',end)),
         buttonFor('Preview estimated timing',()=>{
           if(!start.value||!end.value||!start.checkValidity()||!end.checkValidity()||+end.value>duration+.005)throw Error('Set an interval inside your timeline.');
           preview(estimatedLyrics(lyricLines(text.value),+start.value,Math.min(duration,+end.value)),true)
         }));return
     }
     status.textContent='Leave lyrics blank to use recognized words. To preserve your line breaks, paste matching lyrics. Section tags are skipped.';
     const whisper=buttonFor('Listen with Whisper',()=>{
       verify();
       if(!state.available.whisper_tiny&&!state.available.whisper_base){close();return StudioModels.open()}
       TimelineSpeech.open({project:draft,karaoke:true,onCues:receive})
     });
     controls.append(whisper);
     const srts=jobs().filter(j=>fileExt(j)==='srt');
     if(srts.length){
       const choice=select(Object.fromEntries(srts.map(j=>[j.id,j.file])));
       controls.append(row(field('Timed words in Library',choice),buttonFor('Read SRT',async()=>{
         const response=await fetch('/media/'+encodeURIComponent(choice.value));
         if(!response.ok)throw Error('Could not open the SRT file.');
         const cues=StudioEditor.parseSRT(await response.text());
         if(choice.isConnected)receive(cues)
       })))
     }
     if(detected.length)receive(detected)
   };
   mode.onchange=rebuild;
   area.append(field('Timing source',mode),field('Lyrics · One line per caption',text),source,status,controls,review);
   rebuild()
 }

 return {open,attach,validate,changed,profiles,output}
})();
