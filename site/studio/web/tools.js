'use strict';
// This script loads in the head so the first paint uses the saved palette.
// The studio binds a different loopback port on each launch.
function setTheme(mode, remember=false){
 document.documentElement.dataset.theme=mode;
 document.querySelector('meta[name="theme-color"]').content=mode==='light'?'#f6f2f0':'#16171e';
 for(const b of document.querySelectorAll('#appearance button')) b.setAttribute('aria-pressed', b.dataset.theme===mode);
 if(remember){
  try{document.cookie='video_gen_theme='+mode+'; Path=/; Max-Age=31536000; SameSite=Strict'}catch{}
 }
}
let savedTheme='dark';
try{if(document.cookie.split('; ').includes('video_gen_theme=light'))savedTheme='light'}catch{}
setTheme(savedTheme);

let tool='video',disposeMesh=null,importLabel='';
const fileTypes={image:'.png,.jpg,.jpeg,.webp',video:'.mp4,.mov,.webm,.mkv,.m4v,.avi',audio:'.wav,.mp3,.m4a,.aac,.flac,.ogg'};
fileTypes.visual=fileTypes.image+','+fileTypes.video;
const notes={
 editor:['Timeline','Timeline Studio','timeline','Export video'],
 image:['Image','Image studio','image','Generate image'],
 video:['Video','Shot Studio','film','Generate video'],
 edit:['Resize','Export video','edit','Export MP4','Set the final frame size','Keep the full picture with bars or crop the edges to fill the frame. Choose Lanczos for a fast export or Real-ESRGAN to enhance detail in short clips.'],
 music:['Music','New song','music','Generate song','Give your song a starting point','Choose a style below or describe the instruments, mood and vocal delivery. Leave lyrics empty for instrumental music.'],
 montage:['Music video','Quick montage','montage','Make music video','Cut your visuals to the beat','Pick a track and arrange up to 32 clips and photos. Each gets one cut, then the sequence repeats for the length of the song. Set a tempo if you know it.'],
 narrate:['Audio','Voice & captions','audio','Create audio'],
 voice:['Voice','Voice','voice','Convert vocals','Start with a clean vocal take','Use isolated lead vocals and a clear 5–10 second sample of the authorized singer. Seed-VC uses the reference for this take. Backing audio starts at zero.'],
 faces:['Face swap','Face swap','faces','Swap face','Keep the original performance','Choose a photo or clip and add clear references of the replacement. For a group, add a reference of the original person to help keep other faces unchanged.'],
 reference:['Recast','Recast a scene','reference','Recreate scene','Change the person or outfit','Identify the subject by position and clothing. H3 redraws the scene using your references. Framing and other details can change. Try a short clip first.'],
 mesh:['3D model','New 3D model','mesh','Build 3D model','Start with a model sheet','Use matching views on white or transparent backgrounds, evenly spaced with no labels. Download the GLB for Godot or Blender. Built-in mode can add a texture, spine rig and simple motion. Check the mesh before production use.']
};
const songs=[
 ['After hours','pulse','Night-drive synth pop, deep analog bass, crisp electronic drums, luminous synth arpeggios, airy vocals, spacious midnight mood.',118,'F# minor'],
 ['Final descent','abyss','Dark fantasy trailer score, low bowed strings, pounding frame drums, rising brass and a distant wordless choir, dramatic crescendo.',92,'D minor'],
 ['Sunlit dust','halo','Warm ambient electronica, slow filter sweeps, soft pulsing bass, delicate bells and a wide open cinematic atmosphere.',84,'A minor'],
 ['Golden groove','bloom','Syncopated vintage funk guitar, punchy live drums, mellow electric piano and a playful bass line, bright afternoon energy.',108,'G major']
];
const drafts={},attachments={},toolPanels={};
function initTools(){
 setTheme(document.documentElement.dataset.theme);
 for(const b of document.querySelectorAll('#appearance button')) b.onclick=()=>setTheme(b.dataset.theme,true);
 Object.assign(paths,{
  edit:'M14 3h7v7 M21 3l-7.5 7.5 M10 21H3v-7 M3 21l7.5-7.5 M4 3h4 M3 4v4 M20 21h-4 M21 20v-4',
  music:'M9 17V5l12-2v12 M9 9l12-2 M3 18a3 2.5 0 1 0 6 0a3 2.5 0 1 0-6 0 M15 16a3 2.5 0 1 0 6 0a3 2.5 0 1 0-6 0',
  montage:'M3 6l17-3 1 4-17 3z M4 10h17v10H4z M9 5l-2 4 M15 4l-2 4 M11 13l4 2-4 2z',
  voice:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M9 22h6',
  faces:'M8 3H4a1 1 0 0 0-1 1v4 M16 3h4a1 1 0 0 1 1 1v4 M3 16v4a1 1 0 0 0 1 1h4 M16 21h4a1 1 0 0 0 1-1v-4 M9 9v2 M15 9v2 M9 15q3 3 6 0',
  reference:'M3 20a7 7 0 0 1 14 0 M6 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0 M19 3v6 M16 6h6 M20 12v3 M18.5 13.5h3',
  mesh:'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10'
 });
 Object.assign(paths,workspaceIcons);
 for(const [key,[name,,symbol]] of Object.entries(notes)){
  const b=button(name,()=>navigateTool(key),'tool');
  b.dataset.tool=key;b.setAttribute('aria-pressed',key==='video');b.prepend(glyph(symbol));$('tools').append(b)
 }
}
function glyph(name){const i=el('i');i.innerHTML=icon(name);return i}
// Only explicit navigation opens the director. Recent renders, reused settings
// and "Add to music video" still target the quick montage and its attachments.
function navigateTool(key){
 if(key!=='montage')return switchTool(key);
 if(sending)return notice('Wait for the import to finish.');
 if(tool!==key||view!=='create')switchTool(key);
 return openDirectorWorkspace()
}
function directorWorkspaceOpen(){return !!document.querySelector('#create > #mv-director.mv-embedded[open]')}
function openDirectorWorkspace(){
 if(sending)return notice('Wait for the import to finish.');
 if(directorWorkspaceOpen())return;
 $('screen').querySelectorAll('video,audio').forEach(n=>n.pause());
 return window.StudioDirector.open(undefined,{embedded:true})
}
function switchTool(key,clear=true){
 if(sending)return notice('Wait for the import to finish.');
 if(directorWorkspaceOpen()&&window.StudioDirector.leave()===false)return;
 if(tool==='narrate'||tool==='image')StudioCreative.leave();
 if(tool==='editor')StudioEditor.leave?.();
 if(tool==='voice'&&key!=='voice')VocalStudio.leave();
 if(tool==='faces'&&key!=='faces')SwapStudio.leave();
 if(tool==='music'&&key!=='music'){SongPlayer.leave();$('songTools').replaceChildren()}
 tool=key;
 document.body.dataset.tool=key;
 for(const b of $('tools').children)b.setAttribute('aria-pressed',b.dataset.tool===tool);
 $('heading').textContent=notes[key][1];$('videoFields').hidden=key!=='video';$('extra').hidden=key==='video';
 $('go').title=key==='video'?'Generate video (Ctrl + Enter)':'';
 if(key==='editor')StudioEditor.mount();
 else if(key==='image'||key==='narrate')StudioCreative.mount(key);
 else if(key!=='video'){
  if(!toolPanels[key])buildPanel(key);
  $('extra').replaceChildren(toolPanels[key]);
  if(key==='voice')VocalStudio.activate();
  if(key==='faces')SwapStudio.activate();
  if(key==='music')StudioMusic.activate()
 }
 if(clear){active=null;showScenes=key==='video'&&!ShotStudio.takes().length;prev='';recent=''}
 openView('create');paint();
}
function buildPanel(k){
 const panel=el('div','fields');toolPanels[k]=panel;drafts[k]={};attachments[k]={};
 const info=t=>panel.append(el('p','tip',t));
 const row=(...items)=>{const box=el('div','two');box.append(...items);panel.append(box)};
 const field=(key,name,kind,value,extra)=>{
  const box=el('div'),id=k+'-'+key;const label=el('label','',name);label.htmlFor=id;box.append(label);
  let c;
  if(kind==='select'){
   let wrap=el('div','select');c=el('select');for(const [v,l] of Object.entries(extra))c.add(new Option(l,v));wrap.append(c,glyph('down'));box.append(wrap)
  }else{
   c=el(kind==='text'?'textarea':'input');
   if(kind==='text'){c.placeholder=extra;c.maxLength=key==='lyrics'?6000:k==='reference'?1800:2400}
   else if(kind==='number'){c.type='number';c.min=extra[0];c.max=extra[1];c.placeholder=extra[2]||''}
   else {c.placeholder=extra;c.maxLength=48}
   box.append(c)
  }
  c.id=id;c.value=value;c.oninput=()=>{controls();if(!active&&['method','layout','ratio','export','style'].includes(key)){prev='';stage(null)}};
  drafts[k][key]=c;return box
 };
 const select=(key,name,value,opts)=>field(key,name,'select',value,opts);
 const number=(key,name,value,min,max,place)=>field(key,name,'number',value,[min,max,place]);
 const optional=(title,...fields)=>{const wrapper=el('details','more'),sum=el('summary','',title);sum.prepend(glyph('sliders'));sum.append(glyph('down'));wrapper.append(sum,...fields);panel.append(wrapper)};
 const seed=()=>number('seed','Seed','',0,4294967295,'Random');
 const attach=(role,title,accept,max=1,required=true)=>{
  const box=el('div','asset'),label=el('div','row'),cap=el('label','',title),file=el('input');
  file.id=k+'-'+role;file.type='file';file.hidden=true;file.multiple=max>1;file.accept=fileTypes[accept];
  if(!required)cap.append(el('em','','Optional'));
  const area=el('div','dropzone'),buttonPick=button('Add '+({visual:'photo or video',video:'video',audio:'audio',image:'image'})[accept],()=>file.click(),'addFile');
  buttonPick.prepend(glyph(accept==='audio'?'music':accept==='video'?'film':'upload'));
  const list=el('div','assetList');
  const spec={max,accept,required,title,items:[],list,area,buttonPick};
  attachments[k][role]=spec;
  file.onchange=()=>{addFiles(spec,[...file.files]);file.value=''};
  cap.htmlFor=file.id;
  const from=button('From Library',()=>pickFromLibrary(spec),'fromLibrary');
  from.prepend(glyph('grid'));label.append(cap,from);
  area.ondragover=e=>{e.preventDefault();area.classList.add('drag')};
  area.ondragleave=()=>area.classList.remove('drag');
  area.ondrop=e=>{e.preventDefault();e.stopPropagation();area.classList.remove('drag');addFiles(spec,[...e.dataTransfer.files])};
  area.append(file,list,buttonPick);box.append(label,area);panel.append(box);return box
 };
 const size=()=>select('export','Export size','hd',{hd:'1080p',uhd:'4K UHD','720':'720p'});
 const ratioField=()=>select('ratio','Shape',k==='edit'?'auto':'wide',{...(k==='edit'?{auto:'Match source'}:{}),wide:'16:9 · Wide',tall:'9:16 · Tall',square:'1:1 · Square'});
 if(k==='edit'){
  attach('source','Source clip','video');
  panel.append(select('method','Upscaler','lanczos',{lanczos:'Lanczos · Fast resize',realesrgan:'Real-ESRGAN · AI detail'}));
  row(size(),ratioField());
  panel.append(select('fit','Frame edges','fit',{fit:'Fit · Preserve full image',fill:'Fill · Crop to frame'}));
  info('Both methods keep the soundtrack. For tall footage, 4K exports at 2160 × 3840.')
 }else if(k==='music'){
  StudioMusic.mount({panel,field,row,select,number,optional,seed,attach});
 }else if(k==='montage'){
  attach('soundtrack','Song','audio');attach('visuals','Photos & clips in play order','visual',32);
  row(select('beats','Cut every','4',{1:'1 beat',2:'2 beats',4:'4 beats',8:'8 beats',16:'16 beats'}),number('bpm','BPM · 0 for auto',0,0,240));
  row(size(),ratioField());
  panel.append(select('style','Overlay','clean',{clean:'Clean picture',pulse:'Live waveform'}));
  info('Cuts repeat to the end of the track, up to 30 minutes. Photos slowly zoom in. Clips use their opening seconds and the song replaces clip audio.')
 }else if(k==='voice'){
  const source=attach('source','Lead vocal','audio'),reference=attach('reference','Singer sample','audio');
  const backing=attach('backing','Backing track','audio',1,false);
  return VocalStudio.mount({panel,source,reference,backing,seed:seed(),...StudioKit.attach(k,panel)})
 }else if(k==='faces'){
  SwapStudio.mount({panel,attach,select,field,row})
 }else if(k==='reference'){
  attach('source','Original photo or clip','visual');attach('reference','New person · Up to 3 files','visual',3);
  panel.append(field('prompt','Who should change?','text','','Replace the person in the red jacket on the left, keeping the same pose and movement.'));
  row(select('quality','Render size','draft',{draft:'352p · Draft',standard:'480p'}),number('steps','Steps',20,8,40));optional('Variation',seed());
  info('Experimental · H3 Ref2VA redraws the whole frame. Use authorized likenesses. The original audio is kept. Begin with 4 seconds or a photo.')
 }else if(k==='mesh'){
  const source=attach('source','Model sheet or cutout','image');
  panel.append(select('method','Reconstruction','silhouette',{
   silhouette:'Built-in · Colored silhouette',triposr:'TripoSR · Vertex colors',triposg:'TripoSG · Detailed shape',
   hunyuan:'Hunyuan3D 2 MV · Multiple views',
   hunyuan2:'Hunyuan3D 2 · Single image',hunyuan21:'Hunyuan3D 2.1 · Single image'
  }));
  const layout=select('layout','Sheet layout','single',{single:'Single front view',pair:'2 across',triple:'3 across',strip:'4 across',grid:'2 × 2 grid'});
  const order=field('views','View order · Optional','input','','front, left, back, right');
  panel.append(layout,order);
  panel.append(select('detail','Mesh detail','standard',{draft:'Draft',standard:'Standard',high:'High'}));
  const texture=select('texture','Texture','true',{'true':'Bake surface colors','false':'Vertex colors'});
  optional('Materials, rig and animation',texture,
   select('finish','Surface finish','matte',{matte:'Matte',gloss:'Gloss',metal:'Metal'}),
   select('rig','Rig','none',{none:'No bones',spine:'Spine chain'}),
   select('motion','Animation','still',{still:'Static',turn:'Turntable',sway:'Sway with spine'}));
  const materials=panel.lastElementChild,variation=seed(),help=el('p','tip');
  panel.append(variation,help);
  panel.syncMethod=method=>{
   const tripo=method==='triposr'||method==='triposg',builtIn=method==='silhouette';
   const single=tripo||method==='hunyuan2'||method==='hunyuan21';
   source.querySelector('label').textContent=single?'Single cutout':'Model sheet or cutout';
   layout.hidden=order.hidden=single;
   materials.hidden=!builtIn&&!tripo;texture.hidden=!builtIn;variation.hidden=builtIn||method==='triposr';
   const tips=single?'Use one isolated object on a plain background or transparency. ':
    'Default order is front, left, back, right. Read across each row and include a front view. ';
   help.textContent=tips+(builtIn?'Sway adds a spine automatically.':
    method==='triposr'?'TripoSR predicts surface colors. CPU rendering can take several minutes.':
    method==='triposg'?'TripoSG generates untextured geometry. Use Draft first on GPUs with 8 GB VRAM.':
    'AI exports an untextured GLB. Higher detail needs more memory.')
  }
 }
 if(k==='music'){
  const open=button('Music video director',()=>window.StudioDirector.open(),'small directorEntry');
  open.prepend(glyph('montage'));open.setAttribute('aria-haspopup','dialog');
  StudioMusic.addDirector(open)
 }else if(k==='montage'){
  const open=button('Director Studio',openDirectorWorkspace,'small directorEntry');
  open.title='Plan and edit your video scene by scene';
  open.prepend(glyph('montage'));open.append(glyph('arrow'));panel.prepend(open)
 }
 window.StudioKit?.attach(k,panel)
}


function redrawFiles(spec){
 if(spec.redraw){
  window.StudioKit?.changed(spec);spec.redraw();controls();window.draftChanged?.();return
 }
 const items=spec.items;
 spec.buttonPick.hidden=items.length>=spec.max;spec.list.replaceChildren();
 items.forEach((a,n)=>{
  const line=el('div','fileLine');
  const ext=a.name.split('.').pop().toLowerCase();
  let thumb=button('',()=>previewAsset(a),'fileTitle');thumb.title='Preview '+a.name;
  if(fileTypes.image.split(',').includes('.'+ext)&&a.url){let pic=el('img');pic.src=a.url;pic.alt='';thumb.append(pic)}
  else thumb.append(glyph(fileTypes.audio.includes('.'+ext)?'music':'film'));
  thumb.append(el('span','',a.name));line.append(thumb);
  const action=(i,t,fn)=>{const b=button('',fn,'move');b.title=t;b.setAttribute('aria-label',t);b.append(glyph(i));line.append(b)};
  const swap=i=>{[items[n],items[i]]=[items[i],items[n]];redrawFiles(spec)};
  if(n)action('left','Move earlier',()=>swap(n-1));
  if(n<items.length-1)action('right','Move later',()=>swap(n+1));
  action('x','Remove '+a.name,()=>{if(a.file)URL.revokeObjectURL(a.url);items.splice(n,1);redrawFiles(spec);if(!active){prev='';stage(null)}});
  spec.list.append(line)
 });
 if(tool==='faces'&&Object.values(attachments.faces).includes(spec))SwapStudio.inputsChanged();
 window.StudioKit?.changed(spec);controls();window.draftChanged?.()
}
function previewAsset(a){
 if(!a.url)return notice('The original import is saved for reuse. Select a new file to change it.');
 const ext='.'+a.name.split('.').pop().toLowerCase();
 const kind=fileTypes.image.split(',').includes(ext)?'img':fileTypes.audio.split(',').includes(ext)?'audio':'video';
 const p=el(kind,'inspect');p.src=a.url;p.controls=true;p.alt=a.name;
 dialog('Source preview',a.name);$('about').prepend(p)
}
function clearSingle(spec){
 for(const a of spec.items)if(a.file)URL.revokeObjectURL(a.url);
 spec.items=[]
}
function addFiles(spec,files){
 if(!spec||!files.length)return;
 if((spec.replaceSingle?0:spec.items.length)+files.length>spec.max)return notice('Choose up to '+spec.max+' files here.');
 for(const f of files){
  const type='.'+f.name.split('.').pop().toLowerCase();
  if(!fileTypes[spec.accept].split(',').includes(type))return notice('Choose '+fileTypes[spec.accept].replaceAll(',',', ')+'.');
  if(f.size>2147483648||!f.size)return notice('Choose a nonempty file up to 2 GB.')
 }
 if(spec.replaceSingle)clearSingle(spec);
 for(const f of files)spec.items.push({file:f,name:f.name,url:URL.createObjectURL(f)});
 redrawFiles(spec);if(!active){prev='';stage(null)}
}
function fileExt(j){return j.file?.split('.').pop().toLowerCase()||'mp4'}
function fromJob(j){return {id:'job.'+j.id,name:j.file,url:'/media/'+j.id}}
function pickFromLibrary(spec){
 const jobs=libraryJobs().filter(j=>j.status==='done'&&fileTypes[spec.accept].split(',').includes('.'+fileExt(j)));
 dialog(spec.title,jobs.length?'':'No matching items in your Library yet. Add a file from your computer.');
 for(const j of jobs){
  const b=button('',()=>{if(spec.replaceSingle)clearSingle(spec);if(spec.items.length>=spec.max)return notice('Remove one file before adding another.');spec.items.push(fromJob(j));redrawFiles(spec);$('dialog').close();if(!active){prev='';stage(null)}},'libraryChoice');
  if(j.thumb){let i=el('img');i.src='/poster/'+j.id;i.alt='';b.append(i)}else b.append(glyph('music'));
  const t=el('div');t.append(el('strong','',j.settings.prompt),el('small','',j.file));b.append(t);$('about').append(b)
 }
}
let customReady=true;
function toolControls(){
 customReady=true;
 if(tool==='voice')VocalStudio.controls();
 if(tool==='faces')SwapStudio.controls();
 if(tool==='music')return StudioMusic.controls();
 if(tool==='editor'){customReady=StudioEditor.controls()!==false;return tool}
 if(tool==='image'||tool==='narrate'){customReady=StudioCreative.controls(tool)!==false;return tool}
 const c=drafts[tool],isMesh=tool==='mesh',withAI=isMesh&&c.method.value!=='silhouette';
 if(isMesh)toolPanels.mesh.syncMethod(c.method.value);
 const aiResize=tool==='edit'&&c.method.value==='realesrgan'&&state.available.edit;
 const key=aiResize?'realesrgan':withAI?c.method.value:tool;
 const ok=state.available[key];
 const hint=aiResize?(!ok?'Choose Real-ESRGAN in Models to install the upscaler. ':'')+'Use up to 12 seconds of 1080p footage. AI processes each frame separately, up to 30 fps. It can take time and introduce flicker.':
 !ok&&online?(tool==='edit'||tool==='montage'?'FFmpeg is missing. Install FFmpeg and reopen Video Gen.':'Choose '+labels[key]+' in Models to install the required files.'+(state.setup?' '+state.setup:'')) :
 key==='triposr'?'Tripo AI & Stability AI · MIT · Local rendering, no account or fee.':
 key==='triposg'?'VAST-AI-Research · MIT and Apache 2.0 components · Windows NVIDIA GPU with 8 GB+ VRAM.':
 withAI?'Tencent’s license excludes the EU, UK and South Korea, including use of outputs. Built-in mode works without Hunyuan3D.':
 isMesh?'Built-in uses the visible outline and projected colors. You can import this GLB into Godot or Blender.':'';
 $('warning').hidden=!hint;$('warning').textContent=hint;
 $('info').textContent=({music:'MP3 · 320 kbps · Music folder',voice:({flac:'FLAC · Lossless',wav:'WAV · 16 bit'}[c.format?.value]||'MP3 · 320 kbps')+' · Music folder',mesh:'GLB · Meshes folder',montage:'MP4 · Song length · Videos folder',edit:'MP4 · Original audio · Videos folder'})[tool]||'Photo → PNG   ·   Video → MP4';
 return key
}
async function toolPayload(k){
 if(k==='montage'&&directorWorkspaceOpen())throw Error('Open Quick montage to render those clips.');
 if(k==='editor')return StudioEditor.payload();
 if(k==='image'||k==='narrate')return StudioCreative.payload(k);
 if(k==='voice')VocalStudio.validate();
 if(k==='faces')SwapStudio.validate();
 const s={model:k,assets:{}};
 for(const [name,c] of Object.entries(drafts[k])){
  if(k==='voice'&&name==='backingEnabled')continue;
  if(k==='faces'&&name==='groupShot')continue; // Project-only toggle. The engine uses assets.match.
  if(k==='mesh'&&c.closest('[hidden]'))continue;
  if(!c.checkValidity()||(['prompt','duration','steps','bpm'].includes(name)&&!c.value.trim()&&!(k==='montage'&&name==='bpm'))){
   for(let parent=c.closest('details');parent;parent=parent.parentElement?.closest('details'))parent.open=true;
   c.focus();throw Error('Check the '+(c.labels?.[0]?.textContent||name)+' field.')
  }
  s[name]=c.type==='number'||['beats','strength'].includes(name)?c.value===''?(name==='bpm'?0:null):+c.value:c.value
 }
 window.StudioKit?.validate(k,s);
 let count=0;
 for(const spec of Object.values(attachments[k])){
  if(spec.excluded)continue;
  if(spec.required&&!spec.items.length)throw Error('Add a file for '+spec.title.toLowerCase()+'.');
  count+=spec.items.filter(a=>!a.id).length
 }
 let i=0;
 for(const [role,spec] of Object.entries(attachments[k])){
  const group=s.assets[role]=[];
  if(spec.excluded)continue;
  for(const a of spec.items){
   if(!a.id){
    importLabel='Importing '+(++i)+' of '+count+'…';controls();
    const r=await fetch('/api/upload?name='+encodeURIComponent(a.name),{method:'POST',headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:a.file});
    if(!r.ok)throw Error((await r.json()).error||'Unable to import this file.');
    a.id=(await r.json()).id
   }
   group.push({id:a.id,name:a.name})
  }
 }
 return k==='music'?StudioMusic.payload(s):s
}
function resetPanel(k){
 if(k==='editor'){StudioEditor.reset();return switchTool(k)}
 if(k==='image'||k==='narrate'){StudioCreative.reset(k);return switchTool(k)}
 for(const spec of Object.values(attachments[k]||{}))for(const a of spec.items)if(a.file)URL.revokeObjectURL(a.url);
 delete toolPanels[k];switchTool(k)
}
function loadPanel(s){
 if(['editor','image','narrate'].includes(s.model)){
  switchTool(s.model);
  const result=s.model==='editor'?StudioEditor.load(s):StudioCreative.load(s);
  return Promise.resolve(result).then(()=>{prev='';recent='';paint()}).catch(e=>notice(e.message))
 }
 resetPanel(s.model);
 for(const [name,field] of Object.entries(drafts[tool]))if(s[name]!=null)field.value=s[name];
 for(const [role,a] of Object.entries(s.assets)){
  const spec=attachments[tool][role];if(!spec)continue;
  spec.items=a.map(x=>({...x,url:tool==='faces'||tool==='voice'||x.id.startsWith('job.')?assetURL(x.id):null}));redrawFiles(spec)
 }
 if(s.model==='voice')VocalStudio.restore(s);
 if(s.model==='faces')SwapStudio.restore(s);
 if(s.model==='music')window.StudioMusic?.restore?.(s);
 controls();notice('Loaded your settings and original files.')
}
function sendAsset(j,key,role){
 switchTool(key);const spec=attachments[key][role];
 if(spec.max===1)clearSingle(spec);
 if(spec.items.length>=spec.max)return notice('Remove a file first.');
 spec.items.push(fromJob(j));redrawFiles(spec);
 if(role==='soundtrack'&&j.settings.bpm)drafts.montage.bpm.value=j.settings.bpm;
 prev='';stage(null);notice('Added to '+notes[key][0]+'.')
}
function outputActions(j,add=(symbol,title,fn)=>{
 const b=button(title,fn,'small');b.prepend(glyph(symbol));$('nextSteps').append(b)
}){
 const ext=fileExt(j);
 if(['mp3','wav','flac','png','mp4'].includes(ext))add('timeline','Add to timeline',()=>{switchTool('editor');StudioEditor.addJob(j)});
 if(['mp3','wav','flac','mp4'].includes(ext))add('audio','Audio & captions',()=>{switchTool('narrate');StudioCreative.addJob(j,'narrate')});
 if(ext==='png')add('image','Edit picture',()=>{switchTool('image');StudioCreative.addJob(j,'image')});
 if(ext==='mp4')add('edit','Resize to 1080p or 4K',()=>sendAsset(j,'edit','source'));
 if(ext==='mp4'||ext==='png'){
  add('montage','Add to music video',()=>sendAsset(j,'montage','visuals'));add('faces','Swap face',()=>sendAsset(j,'faces','source'));add('reference','Recast',()=>sendAsset(j,'reference','source'))
 }
 if(['mp3','wav','flac'].includes(ext)){
  if(j.settings.model==='narrate'&&j.settings.operation==='stems'){
   const music=j.settings.part==='instrumental';
   add('voice',music?'Use as backing track':'Use as lead vocal',()=>sendAsset(j,'voice',music?'backing':'source'))
  }
  if(j.settings.model==='music')add('music','Compare takes',()=>compareTakes(j));
  add('montage','Music video director',()=>window.StudioDirector.open(j));
  add('montage','Make music video',()=>sendAsset(j,'montage','soundtrack'));
 }
 if(ext==='png')add('mesh','Make 3D model',()=>sendAsset(j,'mesh','source'));
 window.StudioKit?.output(j,add);
 add('folder','Open folder',()=>api('folder',{id:j.id}).catch(e=>notice(e.message)))
}
function mediaStage(j){
 const screen=$('screen'),url='/media/'+j.id,ext=fileExt(j);
 const a=$('download');a.href=url;a.download=j.file;a.replaceChildren(glyph('save'),'Save '+ext.toUpperCase());
 if(ext==='srt')StudioCreative.captions(j);
 else if(ext==='glb')disposeMesh=window.videoGenMesh(screen,url);
 else{
  const p=el(['mp3','wav','flac'].includes(ext)?'audio':ext==='png'?'img':'video');
  if(['mp3','wav','flac'].includes(ext))soundArt(screen,j.settings.seed||0);
  p.controls=true;p.playsInline=true;p.preload='metadata';p.alt=j.settings.prompt;p.loop=ext==='mp4';
  if(ext==='mp4'&&j.thumb)p.poster='/poster/'+j.id;
  p.onerror=()=>notice('Open the output folder to view the original file.');
  p.src=url;screen.append(p)
 }
 outputActions(j)
}
function soundArt(box,seed=0){
 const art=el('div','soundArt');
 const sampleStep=box.classList.contains('frame')?3:1;
 for(let i=0;i<102;i+=sampleStep){
  const bar=el('b');bar.style.height=8+Math.abs(46*Math.sin(i*.19+seed)+19*Math.cos(i*.8)+20*Math.sin(i*1.7)+10*Math.cos(i*2.9))+'%';art.append(bar)
 }
 box.append(art)
}
function songIdea(index){
 const [,key,prompt,bpm,scale]=songs[index];drafts.music.prompt.value=prompt;drafts.music.bpm.value=bpm;drafts.music.keyscale.value=scale;controls();draftChanged();drafts.music.prompt.focus();notice('Loaded style, key and tempo.')
}
function toolIntro(){
 if(tool==='editor')return StudioEditor.intro();
 if(tool==='image'||tool==='narrate')return StudioCreative.intro(tool);
 const screen=$('screen'),n=notes[tool];
 $('tag').textContent=tool==='mesh'&&drafts.mesh.method.value!=='silhouette'?labels[drafts.mesh.method.value]:labels[tool];
 $('caption').textContent=n[5];
 const a=Object.values(attachments[tool]).flatMap(s=>s.items).find(x=>x.url);
 if(a){
  const ext='.'+a.name.split('.').pop().toLowerCase();
  const kind=fileTypes.image.split(',').includes(ext)?'img':fileTypes.audio.split(',').includes(ext)?'audio':'video';
  if(kind==='audio')soundArt(screen,3);
  const p=el(kind);p.src=a.url;p.controls=true;p.preload='metadata';p.alt=a.name;
  screen.append(p);$('tag').textContent='Source preview';return
 }
 if(tool==='voice')soundArt(screen,5);
 else{
  const art=el('div','toolArt '+tool);
  if(['edit','montage'].includes(tool)){
   for(const [k] of (tool==='edit'?[starters[1]]:starters.slice(0,3))){const pic=el('img');pic.src='/'+k+'.jpg';pic.alt='';art.append(pic)}
  }else art.append(glyph(n[2]));
  screen.append(art)
 }
 const layer=el('div','heroTitle'),title=el('div');title.append(el('h3','',n[4]));layer.append(title);screen.append(layer)
}
function toolShelf(){
 if(!active&&tool==='editor')return;
 if(tool==='editor')StudioEditor.showResult();
 if(!active&&(tool==='image'||tool==='narrate'))return StudioCreative.shelf(tool);
 const media=active?recentJobs():recentJobs().filter(j=>j.settings.model===tool);
 $('shelfSwitch').hidden=!media.length;
 $('shelfSwitch').replaceChildren('View library',glyph('arrow'));
 $('shelfTitle').textContent=media.length?'Recent projects':'More tools';
 if(media.length)$('strip').replaceChildren(...media.slice(0,4).map(mediaCard));
 else $('strip').replaceChildren(...({edit:['video','montage','faces','reference'],montage:['music','video','voice','edit'],voice:['music','montage','video','edit'],faces:['reference','edit','montage','mesh'],reference:['faces','video','edit','mesh'],mesh:['video','reference','edit','faces'],music:['montage','voice','video','edit']})[tool].map(k=>{
  const b=button(notes[k][0],()=>navigateTool(k),'related');b.prepend(glyph(notes[k][2]));return b
 }))
}

// A single player holds the playhead while switching between two Library takes.
function compareTakes(initial){
 const jobs=state.jobs.filter(j=>j.status==='done'&&!j.hiddenLibrary&&j.settings.model==='music'&&['mp3','wav','flac'].includes(fileExt(j)));
 if(jobs.length<2)return notice('Finish two songs or mixes in Music to compare them here.');
 const dialog=el('dialog','takeDialog'),title=el('h2','','Compare takes'),player=el('audio');
 title.id='takeTitle';dialog.setAttribute('aria-labelledby',title.id);
 const close=button('Close',()=>dialog.close(),'small'),rows=[],detail=el('p','tip');
 player.controls=true;player.preload='metadata';
 dialog.append(line(title,close),el('p','tip','Switch between two renders at the same point in the song.'));
 let current=0,position=0,playing=false,sequence=0;
 function choose(which){
  const seq=++sequence;
  if(player.readyState>=1){position=player.currentTime;playing=!player.paused}
  current=which;
  const job=selected();
  rows.forEach(({toggle},i)=>toggle.setAttribute('aria-pressed',String(i===current)));
  player.onloadedmetadata=()=>{
   if(sequence!==seq)return;
   player.currentTime=position<player.duration?position:0;
   if(playing)player.play().catch(()=>{})
  };
  player.src='/media/'+job.id;
  detail.textContent=job.file+' · '+(job.settings.prompt||'Instrumental')
 }
 function selected(){return jobs.find(j=>j.id===rows[current].select.value)}
 const a=jobs.find(j=>j.id===initial?.id)||jobs[0];
 function available(){
  const job=state.jobs.find(j=>j.id===selected().id&&j.status==='done'&&!j.hiddenLibrary);
  if(!job)notice('This take is no longer available.');
  return job
 }
 const b=jobs.find(j=>j!==a&&j.settings.prompt===a.settings.prompt)||jobs.find(j=>j!==a);
 for(const [i,job] of [a,b].entries()){
  const letter=i?'B':'A',select=el('select');
  select.setAttribute('aria-label','Take '+letter);
  for(const j of jobs)select.add(new Option((j.settings.take?'Take '+j.settings.take+' · ':'')+j.file,j.id));
  select.value=job.id;select.onchange=()=>choose(i);
  const toggle=button(letter,()=>choose(i),'small');
  rows.push({toggle,select});dialog.append(line(toggle,select))
 }
 dialog.append(player,detail,line(button('Use in mixer',()=>{
  const job=available();dialog.close();if(!job)return;
  // A new source must not silently inherit another singer's permission.
  sendAsset(job,'music','source');
  const voice=$('music-authorized');voice.checked=false;
  if(attachments.music.reference.items.length||attachments.music.backing.items.length){
   voice.closest('details').open=true;
   notice('Check the singer and backing track for this mix.')
  }
  const op=drafts.music.musicOperation;op.value='remix';op.dispatchEvent(new Event('change',{bubbles:true}));
  controls();draftChanged()
 },'small'),button('Make music video',()=>{const j=available();dialog.close();if(j)window.StudioDirector.open(j)},'primary')));
 document.querySelectorAll('audio,video').forEach(n=>n.pause());
 dialog.onclose=()=>{sequence++;player.pause();player.removeAttribute('src');player.load();dialog.remove()};
 document.body.append(dialog);choose(0);dialog.showModal()
}
