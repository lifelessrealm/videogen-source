'use strict';
// The editor stores an edit list, never raw media or blob URLs. Files are imported
// once into the studio so that saved projects and Library jobs can reopen edits.
window.StudioEditor = (() => {
  const defaults = () => ({
    model:'editor', prompt:'Timeline edit', preset:'youtube', export:'hd', ratio:'wide',
    fit:'fit', fps:30, transition:'cut', overlap:.5,
    sharpen:false, denoise:false, stabilize:false, interpolate:false,
    masterVolume:100, duckLevel:"off", muted:false, assets:{visuals:[], sound:[]}, captions:[]
  });
  const presets = {
    youtube:['YouTube · 16:9','wide','hd',30], shorts:['Shorts · 9:16','tall','hd',30],
    reels:['Reels / TikTok · 9:16','tall','hd',30], square:['Instagram · 1:1','square','hd',30],
    uhd:['4K UHD · 16:9','wide','uhd',30], custom:['Custom']
  };
  const ids = {
    cc:'M3 5h18v14H3zM10 10H7v4h3m7-4h-3v4h3',
    less:'M4 12h16',end:'M19 5v14M5 5l10 7L5 19z',
    trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    zoomIn:'M16 16l5 5M7 10h6M10 7v6M18 10a8 8 0 1 0-16 0 8 8 0 1 0 16 0',
    zoomOut:'M16 16l5 5M7 10h6M18 10a8 8 0 1 0-16 0 8 8 0 1 0 16 0',
    speech:'M3 5h18v13H9l-4 3v-3H3z M6 12v2m3-6v6m3-4v4m3-7v7m3-4v4',
    magnet:'M4 4h5v9a3 3 0 0 0 6 0V4h5v9a8 8 0 0 1-16 0z M4 9h5m6 0h5',
    transition:'M3 6l18 12V6L3 18z',fitTrack:'M8 5H4v14h4M16 5h4v14h-4M8 12h8',
    keys:'M2 6h20v12H2zM5 10h.5M9 10h.5M13 10h.5M17 10h.5M7 14h10',
    downFile:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',
    play:'M7 4l13 8-13 8z', pause:'M7 5h3v14H7zM14 5h3v14h-3z',
    begin:'M5 5v14M19 5L9 12l10 7z', type:'M4 7V4h16v3M12 4v16M8 20h8',
    plus:'M12 4v16M4 12h16', split:'M4 4h5v16H4zM15 4h5v16h-5zM12 2v20',
    zoom:'M4 4h16v16H4zM8 12h8M12 8v8', fitView:'M4 4h16v16H4zM8 12h8',
    mute:'M4 9h4l5-4v14l-5-4H4z M17 9l5 6 M22 9l-5 6',
    undo:'M4 5v7h7M4 12c8-11 18-6 16 6', redo:'M20 5v7h-7M20 12C12 1 2 6 4 18'
  };
  const iconFor = k => {
    if (!ids[k]) return glyph(k);
    const i=el('i');
    i.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+ids[k]+'"/></svg>';
    return i;
  };
  const get = k => $('timeline-'+k);
  const identify = (e,id) => { e.id='timeline-'+id; return e };
  const pack = (name,...items) => { const n=el('div',name);n.append(...items);return n };
  const pair = (a,b) => pack('two',a,b);
  const action = (text,symbol,fn,id,compact=false) => {
    const b=button(compact?'':text,fn,compact?'tl-action':'small');
    if(symbol)b.prepend(iconFor(symbol));
    b.title=text;b.setAttribute('aria-label',text);
    return id?identify(b,id):b;
  };
  const round = t => Math.round(t*1000)/1000;
  const bound = (value,min,max) => Math.max(min,Math.min(value,max));
  const ext = name => '.'+String(name).split('.').pop().toLowerCase();
  const kind = a => fileTypes.image.split(',').includes(ext(a.name))?'img':
    fileTypes.audio.split(',').includes(ext(a.name))?'audio':'video';
  const mediaURL = item => item.id.startsWith('job.')?'/media/'+encodeURIComponent(item.id.slice(4)):
    '/asset/'+encodeURIComponent(item.id);
  const clock = n => Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0')+'.'+Math.floor(10*n%10);
  const percent = n => (n*100)+'%';

  let project=defaults(), selected=null, position=0, playing=false, raf=0;
  let upload=false, epoch=0, zoom=1, snap=true, detailsOpen=false, previewEnd=Infinity;
  let undo=[], redo=[], previewNodes=new Map(), captionNodes=new Map();
  let commonBar,itemActions,showText=true;
  const transitions={
    cut:'Cut',fade:'Cross dissolve',fadeblack:'Dip to black',fadewhite:'Dip to white',
    wipeleft:'Wipe left',wiperight:'Wipe right',wipeup:'Wipe up',wipedown:'Wipe down',
    slideleft:'Slide left',slideright:'Slide right',slideup:'Slide up',slidedown:'Slide down',
    smoothleft:'Smooth left',smoothright:'Smooth right',circleopen:'Iris open',circleclose:'Iris close',
    radial:'Clock sweep',zoomin:'Zoom in',pixelize:'Pixelate',
    dissolve:'Film grain',hblur:'Whip blur',fadegrays:'Silver fade',diagtl:'Diagonal wash',
    vertopen:'Soft curtains',rectcrop:'Film gate',hlslice:'Venetian blinds',
    squeezeh:'Pinch',hlwind:'Wind streaks',wipetr:'Corner reveal'
  };
  const looks={none:'Original',mono:'Monochrome',vivid:'Vivid',warm:'Warm',cool:'Cool',cinema:'Cinema',vintage:'Vintage'};
  const effects={none:'none',mono:'grayscale(1)',warm:'sepia(.22) saturate(1.1)',cool:'hue-rotate(8deg) saturate(.96)',
    vivid:'saturate(1.4) contrast(1.08)',cinema:'contrast(1.14) saturate(.8)',vintage:'sepia(.48) contrast(.9)'};
  const fontList=['Arial','Arial Black','Impact','Georgia','Trebuchet MS','Verdana','Times New Roman','Courier New'];
  const typefaces=new Map(), loadedFaces=new Map();
  let catalogRequest;
  async function fontResource(id){
    const response=await fetch('/api/fonts/'+encodeURIComponent(id),{headers:{'X-Studio':token},cache:'no-store'});
    if(!response.ok)throw Error('Font unavailable.');
    return response;
  }
  function rememberFace(face){
    if(face&&typeof face.name==='string'&&typeof face.key==='string'&&/^[a-z0-9]{1,65}$/.test(face.id)){
      typefaces.set(face.key,face);
    }
  }
  function fontCatalog(){
    if(!catalogRequest){
      catalogRequest=api('fonts').then(data=>{
        for(const face of data.fonts||[])rememberFace(face);
        for(const [cue,node] of captionNodes)node.style.fontFamily=previewFont(cue.font);
      }).catch(()=>{catalogRequest=null});
    }
    return catalogRequest;
  }
  async function assistantFonts(){
    await fontCatalog();
    const fonts=fontList.map(name=>({name,key:name}));
    for(const {name,key} of typefaces.values())fonts.push({name,key});
    return fonts;
  }
  function previewFont(key){
    if(fontList.includes(key))return '"'+key+'", Arial, sans-serif';
    const face=typefaces.get(key);
    if(!face)return 'Arial, sans-serif';
    const alias='StudioFace_'+face.id;
    if(!loadedFaces.has(key)){
      const task=fontResource(face.id).then(r=>r.arrayBuffer()).then(data=>new FontFace(alias,data).load())
        .then(font=>{document.fonts.add(font);return true})
        .catch(()=>{loadedFaces.delete(key);return false});
      loadedFaces.set(key,task);
    }
    return alias+', Arial, sans-serif';
  }
  function fillFontSelector(select,clip){
    select.replaceChildren();
    const add=(name,rows)=>{
      if(!rows.length)return;
      const group=el('optgroup');group.label=name;
      for(const item of rows)group.append(new Option(item.name,item.key));
      select.append(group);
    };
    const faces=[...typefaces.values()];
    add('My fonts',faces.filter(f=>f.custom));
    add('Studio fonts',faces.filter(f=>!f.custom));
    add('System fonts',fontList.map(name=>({key:name,name})));
    if(!fontList.includes(clip.font)&&!typefaces.has(clip.font)){
      select.append(new Option('Missing · Arial fallback',clip.font));
    }
    select.value=clip.font;
    select.style.fontFamily=previewFont(clip.font);
  }
  async function importFace(file){
    if(!/\.(ttf|otf)$/i.test(file.name)||file.size>16*1024*1024)throw Error('Choose a TTF or OTF up to 16 MB.');
    // Check with the browser font sanitizer before handing the file to the local studio.
    try{await new FontFace('StudioImportCheck',await file.arrayBuffer()).load()}
    catch{throw Error('This font could not be previewed. Choose a valid TTF or OTF.')}
    const response=await fetch('/api/fonts?name='+encodeURIComponent(file.name),{
      method:'POST',headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:file
    });
    const face=await response.json();
    if(!response.ok||!face.custom)throw Error(face.error||'Could not import this font.');
    rememberFace(face);
    return face;
  }
  async function browseFonts(clip){
    if(document.getElementById('timeline-font-browser'))return;
    stop();
    const dialog=identify(el('dialog'),'font-browser');
    const title=identify(el('h2','','Choose a font'),'font-title');
    dialog.setAttribute('aria-labelledby',title.id);
    const close=action('Close font browser',null,()=>dialog.close(),null,true);
    close.textContent='×';
    const search=el('input');search.type='search';search.placeholder='Search fonts';search.setAttribute('aria-label','Search fonts');
    const list=pack('tl-face-list'),status=el('p','tl-face-status','Loading fonts…');
    status.setAttribute('role','status');
    const input=identify(el('input'),'font-file');input.type='file';input.accept='.ttf,.otf';input.hidden=true;
    const pick=action('Import font',null,()=>input.click(),'import-font');
    const legal=action('Font licenses',null,showLicenses,'font-licenses');
    const terms=el('pre','tl-font-terms');terms.hidden=true;
    const tools=pack('tl-face-tools',search,pick);
    const footer=pack('tl-face-foot',el('p','','TTF or OTF · Up to 16 MB. Import trusted fonts you have permission to use. Files stay in your local Fonts folder.'),legal);
    dialog.append(pack('row',title,close),tools,input,status,list,terms,footer);
    document.body.append(dialog);
    const preview=(clip.text.trim()||'New title').replace(/\s+/g,' ').slice(0,60);
    const observer=new IntersectionObserver(entries=>{
      for(const e of entries)if(e.isIntersecting){
        observer.unobserve(e.target);
        const key=e.target.dataset.font;
        e.target.querySelector('span').style.fontFamily=previewFont(key);
        loadedFaces.get(key)?.then(ok=>{
          if(!ok)e.target.querySelector('small').textContent='Preview unavailable';
        });
      }
    },{root:list,rootMargin:'120px'});
    dialog.onclose=()=>{observer.disconnect();dialog.remove()};
    dialog.onkeydown=e=>e.stopPropagation();
    dialog.onpaste=e=>e.stopPropagation();
    function chooseFace(key){
      dialog.close();
      if(selected!==clip||!project.captions.includes(clip))return;
      checkpoint();clip.font=key;render();get('font')?.focus({preventScroll:true});
    }
    function redraw(){
      observer.disconnect();list.replaceChildren();
      const rows=[...typefaces.values(),...fontList.map(name=>({name,key:name,system:true}))];
      rows.sort((a,b)=>Number(!!b.custom)-Number(!!a.custom)||a.name.localeCompare(b.name));
      const query=search.value.trim().toLowerCase();
      for(const row of rows){
        if(!row.name.toLowerCase().includes(query))continue;
        const item=button('',()=>chooseFace(row.key),'tl-face');
        item.dataset.font=row.key;item.setAttribute('aria-pressed',String(clip.font===row.key));
        item.append(pack('row',el('b','',row.name),el('small','',row.system?'System':row.custom?'Imported':'Studio')),el('span','',preview));
        list.append(item);observer.observe(item);
      }
      status.textContent=!list.childElementCount?'No fonts match your search.':!typefaces.size?'Studio fonts unavailable. Showing system fonts.':'';
    }
    async function showLicenses(){
      const show=terms.hidden;
      terms.hidden=!show;tools.hidden=list.hidden=status.hidden=show;
      legal.textContent=show?'Back to fonts':'Font licenses';
      if(!show||terms.textContent)return;
      try{terms.textContent=await (await fontResource('licenses')).text()}catch{terms.textContent='See studio/font-licenses.txt in your installation.'}
    }
    input.onchange=async()=>{
      const file=input.files[0];input.value='';if(!file)return;
      pick.disabled=true;status.textContent='Checking font…';
      try{
        const face=await importFace(file);
        if(dialog.open)chooseFace(face.key);
      }catch(error){status.textContent=error.message}
      finally{pick.disabled=false}
    };
    search.oninput=redraw;
    dialog.showModal();search.focus();
    await fontCatalog();
    if(dialog.open)redraw();
  }
  const animations={none:'Still',fade:'Fade',rise:'Rise',pop:'Pop',slide:'Slide',drop:'Drop',zoom:'Zoom',
    bounce:'Bounce',spin:'Spin',typewriter:'Typewriter',focus:'Focus pull',tracking:'Tracking',
    flip:'Flip up',stamp:'Stamp',swing:'Pendulum',elastic:'Elastic',drift:'Slow drift',
    wipe:'Light sweep',words:'Word by word',pulse:'Heartbeat'};
  const cueDefaults = style => ({
    x:50,y:style==='title'?50:style==='top'?12:88,font:'Arial',size:style==='title'?8.6:5.6,
    bold:true,italic:false,outline:3,shadow:2,box:false,boxColor:'#000000',stroke:'#000000',color:'#ffffff'
  });
  const cueStyle = cue => {
    const next={...cueDefaults(cue.style),...cue};
    if(!Array.isArray(next.karaoke)||next.karaoke.length!==next.text.trim().split(/\s+/).length)delete next.karaoke;
    return next;
  };
  function lyricRange(cue,left,duration){
    return cue.karaoke.map(n=>bound((n*cue.seconds-left)/duration,0,1))
  }
  const layerDefaults = (item,audio) => ({
    trim:0,volume:100,muted:false,speed:1,fadeIn:item.fade??(audio?.15:0),fadeOut:item.fade??(audio?.15:0),
    ...(audio?{role:'dialogue',at:0,clean:false}:{look:'none'}),...item
  });
  const transitionOf=(item,draft=project)=>item.transition&&item.transition!=='inherit'?item.transition:draft.transition??'cut';
  const visuals = () => project.assets.visuals;
  const sound = () => project.assets.sound;
  const lane = clip => visuals().includes(clip)?visuals():sound().includes(clip)?sound():project.captions;
  const save = () => JSON.parse(JSON.stringify(project));
  const onScreen = () => tool==='editor'&&!active&&view==='create'&&!!get('canvas');
  function checkpoint(){
    undo.push(save());
    if(undo.length>35)undo.shift();
    redo=[];
  }
  function restore(from,to){
    if(!from.length||upload)return;
    const current=selected?lane(selected):null,index=current?.indexOf(selected);
    const track=current===visuals()?'visuals':current===sound()?'sound':'captions';
    to.push(save());project=from.pop();
    selected=(track==='captions'?project.captions:project.assets[track])[index]||visuals()[0]||sound()[0]||project.captions[0]||null;
    render();
  }
  function layout(draft=project){
    const fps=draft.interpolate?60:draft.fps??30;
    let total=0,previous=0;
    const spans=draft.assets.visuals.map(item=>{
      const size=Math.max(1,Math.round(fps*item.seconds));
      const overlap=transitionOf(item,draft)==='cut'?0:Math.min(Math.floor(size/2),Math.floor(previous/2),Math.round((item.overlap??draft.overlap??.5)*fps));
      const at=(total-overlap)/fps;
      total+=size-overlap;previous=size;
      return {item,at,length:size/fps,overlap:overlap/fps};
    });
    const duration=total/fps;
    let extent=duration;
    for(const cue of draft.captions) extent=Math.max(extent,cue.at+cue.seconds);
    for(const item of draft.assets.sound)extent=Math.max(extent,(item.at??0)+item.seconds);
    return {spans,duration,extent:duration||extent||10,fps};
  }
  function invalid(){
    if(!visuals().length)return 'Add a photo or video to export.';
    const {duration}=layout();
    if(duration>1800)return 'Keep the video within 30 minutes.';
    if(sound().some(a=>a.at>=duration)||project.captions.some(a=>a.at>=duration))
      return 'A track starts past the last frame. Move it earlier or extend the video.';
    if(project.captions.some(c=>!c.text.trim()))return 'Enter text for each caption.';
    return '';
  }
  function check(){
    const reason=invalid(), {duration,fps}=layout();
    const side={hd:1080,uhd:2160,'720':720}[project.export];
    const dimensions=project.ratio==='square'?[side,side]:project.ratio==='tall'?[side,side*16/9]:[side*16/9,side];
    $('info').textContent=dimensions.join(' × ')+'  ·  '+clock(duration)+'  ·  '+fps+' fps  ·  MP4';
    const hint=online&&!state.available.editor?'Install FFmpeg with ffprobe to export your timeline.':
      upload?'Importing media…':reason&&((visuals().length||sound().length||project.captions.length))?reason:'';
    $('warning').hidden=!hint;$('warning').textContent=hint;
    return !reason&&!upload;
  }
  function changed(){
    controls();
    document.dispatchEvent(new CustomEvent('timelinechange'));
  }
  function render(){
    stop();
    if(tool!=='editor')return;
    position=bound(position,0,layout().extent);
    mount();
    if(active)choose(null);else intro();
    changed();
  }
  function focusClip(item){
    selected=item;
    if(visuals().includes(item)){
      const span=layout().spans[visuals().indexOf(item)];
      position=span.at+span.overlap;
    }else position=item.at;
    render();
    if($('extra'))$('extra').scrollTop=0;
  }

  // Timecodes are parsed as numbers. Imported subtitle text is always plain text.
  const stamp = value => {
    const ms=Math.round(value*1000);
    return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
      .map(x=>String(x).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');
  };
  function parseSRT(text){
    const entries=[];
    const re=/^(\d{1,2}):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d\d):(\d\d)[,.](\d{1,3})/;
    const seconds=(m,i)=>Number(m[i])*3600+Number(m[i+1])*60+Number(m[i+2])+Number('0.'+m[i+3]);
    for(const block of String(text).replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n/)){
      const lines=block.split('\n'),idx=lines.findIndex(line=>re.test(line.trim()));
      if(idx<0)continue;
      const m=lines[idx].trim().match(re);
      const at=seconds(m,1),end=seconds(m,5);
      const words=lines.slice(idx+1).join('\n').trim();
      if(end<=at||at>=1800||end-at>1800||!words||words.length>500)
        throw Error('Check subtitle timing and keep each cue within 500 characters.');
      entries.push({at,seconds:Math.max(.05,round(end-at)),text:words,style:'subtitle',animation:'none'});
    }
    if(!entries.length)throw Error('Choose an SRT file with timed subtitles.');
    return entries;
  }
  function addSRT(text){return addCues(parseSRT(text))}
  function addCues(entries){
    if(!Array.isArray(entries)||!entries.length)throw Error('No captions found.');
    if(project.captions.length+entries.length>2000)throw Error('Use up to 2,000 captions.');
    const cues=entries.map(c=>cueStyle({style:'subtitle',animation:'none',...c}));
    if(cues.some(c=>!Number.isFinite(c.at)||c.at<0||!Number.isFinite(c.seconds)||c.seconds<=0||!c.text?.trim()))
      throw Error('Check the caption timing and text.');
    checkpoint();project.captions.push(...cues);focusClip(cues[0]);
    notice(cues.length+' captions added.');
    return cues.length;
  }
  function transcribe(){
    stop();
    if(!visuals().length)return notice('Add video or a still image before creating subtitles.');
    if(!window.TimelineSpeech)return notice('Automatic captions are unavailable. Reopen Video Gen.');
    const revision=epoch;
    window.TimelineSpeech.open({project:save(),onCues:cues=>{
      if(revision!==epoch)throw Error('The original timeline has changed. Reopen it to add captions.');
      return addCues(cues);
    }});
  }
  function exportSRT(){
    const content=[...project.captions].sort((a,b)=>a.at-b.at).map((c,i)=>
      (i+1)+'\r\n'+stamp(c.at)+' --> '+stamp(c.at+c.seconds)+'\r\n'+c.text.trim().replace(/\r?\n/g,'\r\n')+'\r\n').join('\r\n');
    const anchor=el('a');
    anchor.href=URL.createObjectURL(new Blob([content],{type:'application/x-subrip;charset=utf-8'}));
    anchor.download='captions.srt';anchor.click();setTimeout(()=>URL.revokeObjectURL(anchor.href),5000);
  }
  function addTitle(){
    if(project.captions.length>=2000)return notice('The timeline supports 2,000 captions.');
    const {duration}=layout();
    const at=round(duration&&position>=duration?0:position);
    const title=cueStyle({text:'New title',at,seconds:duration?Math.max(.1,Math.min(3,round(duration-at))):3,style:'title',animation:'fade'});
    checkpoint();project.captions.push(title);focusClip(title);get('text')?.select();
  }
  function measure(url,type){
    if(type==='img')return Promise.resolve(4);
    return new Promise(resolve=>{
      const p=el(type);
      const done=()=>{
        const value=Number.isFinite(p.duration)?p.duration:5;
        clearTimeout(timer);p.onerror=null;p.onloadedmetadata=null;p.removeAttribute('src');p.load();
        resolve(bound(round(value),.1,1800));
      };
      const timer=setTimeout(done,4000);
      p.preload='metadata';p.onerror=p.onloadedmetadata=done;p.src=url;
    });
  }
  function appendClip(item){
    const audio=kind(item)==='audio',list=audio?sound():visuals();
    if(list.length>=(audio?8:24))throw Error('Use up to 24 visual clips and eight audio layers.');
    item.trim=0;item.volume=kind(item)==='img'?0:100;
    if(audio)item.at=position<layout().duration?round(position):0;
    Object.assign(item,layerDefaults(item,audio));
    list.push(item);
  }
  async function imports(files){
    if(!files.length||upload)return;
    const revision=epoch;
    upload=true;checkpoint();let latest=null;
    if(tool==='editor')changed();
    try{
      for(const file of files){
        if(![...fileTypes.visual.split(','),...fileTypes.audio.split(',')].includes(ext(file.name)))
          throw Error('Add a photo, video or audio recording here. Use Import SRT for subtitles.');
        const url=URL.createObjectURL(file);
        let seconds;
        try{seconds=await measure(url,kind(file))}finally{URL.revokeObjectURL(url)}
        if(epoch!==revision)return;
        const res=await fetch('/api/upload?name='+encodeURIComponent(file.name),{
          method:'POST', headers:{'X-Studio':token,'Content-Type':'application/octet-stream'},body:file
        });
        const value=await res.json();
        if(!res.ok)throw Error(value.error||'Could not import the file.');
        if(epoch!==revision)return;
        const item={id:value.id,name:value.name||file.name,seconds};
        appendClip(item);latest=item;
      }
    }catch(e){notice(e.message)}
    finally{
      if(epoch===revision){
        upload=false;
        if(latest)focusClip(latest);
        else if(tool==='editor')changed();
      }
    }
  }
  async function addJob(job){
    if(!job||job.status!=='done'||upload)return;
    try{
      const type=fileExt(job);
      if(type==='srt'){
        const res=await fetch('/media/'+job.id);
        if(!res.ok)throw Error('Could not open the transcript.');
        return addSRT(await res.text());
      }
      if(!['mp4','mp3','wav','flac','png'].includes(type))return notice('Choose video, audio, pictures or captions.');
      const revision=epoch;
      const item={id:'job.'+job.id,name:job.file};
      item.seconds=bound(round(job.media?.duration||job.settings.duration||await measure(mediaURL(item),kind(item))),.1,1800);
      if(epoch!==revision)return;
      checkpoint();appendClip(item);focusClip(item);
    }catch(e){notice(e.message)}
  }
  function libraryPick(){
    const items=libraryJobs().filter(j=>j.status==='done'&&['mp4','mp3','wav','flac','png','srt'].includes(fileExt(j)));
    dialog('Add from Library',items.length?'':'No compatible media yet. Import a file from your computer.');
    for(const job of items){
      const b=button('',()=>{$('dialog').close();addJob(job)},'libraryChoice');
      if(job.thumb){const p=el('img');p.src='/poster/'+job.id;p.alt='';b.append(p)}
      else b.append(iconFor(fileExt(job)==='mp3'?'music':fileExt(job)==='srt'?'type':'film'));
      b.append(pack('',el('strong','',job.settings.prompt),el('small','',job.file)));
      $('about').append(b);
    }
  }
  function dropTarget(node){
    node.ondragover=e=>{e.preventDefault();node.classList.add('drag')};
    node.ondragleave=()=>node.classList.remove('drag');
    node.ondrop=e=>{e.preventDefault();e.stopPropagation();node.classList.remove('drag');imports([...e.dataTransfer.files])};
    return node;
  }

  function field(owner,key,label,opts={}){
    const box=el('div'),name=el('label','',label);
    const id=opts.id||key;
    const c=identify(el(opts.menu?'select':opts.multiline?'textarea':'input'),id);
    name.htmlFor=c.id;
    box.append(name);
    if(opts.menu){
      const choices=Array.isArray(opts.menu)?opts.menu:Object.entries(opts.menu);
      for(const [value,title] of choices)c.add(new Option(title,value));
      box.append(pack('select',c,glyph('down')));
    }else{
      if(opts.numeric){
        c.type='number';c.min=opts.min??0;c.max=opts.max??1800;c.step=opts.step??.01;
      }else if(opts.color)c.type='color';
      else c.maxLength=opts.multiline?500:100;
      box.append(c);
    }
    const clear=opts.color&&owner[key]==='transparent';
    c.value=clear?(owner[key+'Last']||(key==='color'?'#ffffff':'#000000')):owner[key]??opts.fallback??'';
    if(opts.color){
      const btn=el('button','tl-clear-color','Transparent');
      btn.type='button';
      btn.title=(clear?'Restore ':'Make transparent · ')+label;
      btn.setAttribute('aria-label',label+' transparent');
      btn.setAttribute('aria-pressed',String(clear));
      box.classList.toggle('tl-no-color',clear);
      btn.onclick=()=>{
        checkpoint();
        if(clear)owner[key]=c.value;
        else {owner[key+'Last']=c.value;owner[key]='transparent'}
        render();changed();
      };
      box.append(btn);
    }
    let before=c.value;
    if(key==='text'){
      let editing=false;
      c.oninput=()=>{
        if(!editing){checkpoint();editing=true}
        owner.text=c.value;
        if(owner.karaoke&&owner.karaoke.length!==owner.text.trim().split(/\s+/).length){
          delete owner.karaoke;notice('Word count changed. This line is now a regular caption.')
        }
        const node=captionNodes.get(owner);
        if(node)node.textContent=c.value;
        const block=document.querySelector('.tl-captions [aria-pressed=true] span');
        if(block)block.textContent=c.value;
        changed();historyButtons()
      };
      c.onblur=()=>{editing=false};
      return box;
    }
    c.onchange=()=>{
      if(!clear&&c.value===before&&key!=='style')return;
      let value=c.value;
      if(opts.numeric||key==='fps'||key==='speed'){
        if(!value||!Number.isFinite(+value)){c.value=before;return}
        value=bound(+value,opts.min??0,opts.max??1800);
      }else if(!value.trim()){c.value=before;return}
      checkpoint();
      if(key==='speed')owner.seconds=bound(round(owner.seconds*owner.speed/value),.1,1800);
      owner[key]=value;
      if(key==='style')Object.assign(owner,{x:50,y:cueDefaults(value).y});
      if(key==='x'||key==='y')updatePlacement(owner);
      if(key==='transition'&&value==='inherit'){delete owner.transition;delete owner.overlap}
      if(key==='preset'&&value!=='custom'){
        const [,ratio,size,fps]=presets[value];
        Object.assign(project,{ratio,export:size,fps,interpolate:false,fit:'fill'});
      }else if(['ratio','export','fps'].includes(key)){
        project.preset='custom';if(key==='fps')project.interpolate=false;
      }
      if(key==='at')position=value;
      if(opts.menu){
        render();
        get(id)?.focus({preventScroll:true});
      }else{
        c.value=value;before=c.value;
        if(owner===selected)document.querySelector('.tl-trimmer')?.refresh();
        if(active)choose(null);else intro();
        changed();
      }
    };
    return box;
  }
  function checkBox(owner,key,label){
    const c=identify(el('input'),key);c.type='checkbox';c.checked=owner[key];
    c.onchange=()=>{checkpoint();owner[key]=c.checked;if(key==='interpolate')project.preset='custom';render()};
    const wrapper=el('label','tl-toggle');
    wrapper.append(c,label);return wrapper;
  }
  function move(item,destination){
    const from=visuals().indexOf(item);
    if(from<0||from===destination||destination<0||destination>=visuals().length)return;
    checkpoint();
    visuals().splice(from,1);visuals().splice(destination,0,item);focusClip(item);
  }
  function split(){
    if(selected&&(sound().includes(selected)||project.captions.includes(selected))){
      const list=lane(selected),audio=list===sound(),min=audio?.1:.05;
      if(list.length>=(audio?8:2000))return notice('Track limit reached.');
      const first=round(position-selected.at),second=round(selected.seconds-first);
      if(first<min||second<min)return notice('Place the playhead inside the selected layer.');
      checkpoint();
      const clone={...selected,at:round(position),seconds:second};
      if(selected.karaoke){
        clone.karaoke=lyricRange(selected,first,second);
        selected.karaoke=lyricRange(selected,0,first);
      }
      selected.seconds=first;
      if(audio){
        clone.trim=round(selected.trim+first*selected.speed);selected.fadeOut=0;clone.fadeIn=0;
      }
      list.splice(list.indexOf(selected)+1,0,clone);
      return focusClip(clone);
    }
    const {spans}=layout();
    const span=spans.find(({at,length})=>position-at>=.1&&at+length-position>=.1);
    if(!span)return notice('Place the playhead inside a clip, away from its edges.');
    if(visuals().length>=24)return notice('The timeline supports 24 visual clips.');
    checkpoint();
    const first=span.item, second={...first}, index=visuals().indexOf(first);
    first.seconds=round(position-span.at);
    second.seconds=round(span.length-first.seconds);
    if(first.keyframes?.length){
      const splitAt=100*first.seconds/span.length;
      const points=first.keyframes,pivot=motionAt(first,splitAt);
      const left=points.filter(k=>k.at<splitAt),right=points.filter(k=>k.at>splitAt);
      if(left.length<points.length)left.push({...pivot,at:splitAt});
      if(right.length<points.length)right.unshift({...pivot,at:splitAt});
      first.keyframes=left.map(k=>({...k,at:round(100*k.at/splitAt)}));
      second.keyframes=right.map(k=>({...k,at:round(100*(k.at-splitAt)/(100-splitAt))}));
    }
    if(kind(first)==='video')second.trim=round(first.trim+first.seconds*first.speed);
    second.transition='cut';first.fadeOut=0;second.fadeIn=0;
    visuals().splice(index+1,0,second);focusClip(second);
  }
  function volumeControl(owner,master=false){
    const key=master?'masterVolume':'volume',name=master?'Master volume':'Clip volume';
    const mute=action('',null,()=>{
      checkpoint();owner.muted=!owner.muted;sync();draw();changed();historyButtons()
    },master?'mute':'clip-mute',true);
    const control=identify(el('input'),key);
    Object.assign(control,{type:'range',min:0,max:200,step:1,value:owner[key]});
    control.setAttribute('aria-label',name);control.title=name+' · Includes export';
    const output=el('output');output.htmlFor=control.id;
    let editing=false;
    function sync(){
      mute.replaceChildren(iconFor(owner.muted?'mute':'volume'));
      mute.title=(owner.muted?'Unmute ':'Mute ')+(master?'master':'clip');
      mute.setAttribute('aria-label',mute.title);mute.setAttribute('aria-pressed',String(owner.muted));
      output.textContent=owner[key]+'%';
      control.style.setProperty('--tl-level',owner[key]/2+'%');
    }
    control.oninput=()=>{
      if(!editing){checkpoint();editing=true}
      owner[key]=+control.value;owner.muted=false;sync();draw();historyButtons();
    };
    control.onchange=()=>{editing=false;changed()};
    sync();
    return pack(master?'tl-volume tl-master':'tl-volume',mute,el('span','',master?'Master':'Volume'),control,output);
  }
  function historyButtons(){
    if(get('undo'))get('undo').disabled=!undo.length||upload;
    if(get('redo'))get('redo').disabled=!redo.length||upload;
  }
  const typePresets={
    Clean:{},Punch:{font:'Impact',color:'#ffe65a',outline:5,shadow:3,animation:'pop'},
    Classic:{font:'Georgia',italic:true,outline:0,shadow:4,animation:'fade'},
    Label:{font:'Arial Black',box:true,boxColor:'#13141f',outline:0,shadow:0,animation:'rise'},
    Neon:{font:'Trebuchet MS',color:'#abffe9',stroke:'#3e2679',outline:5,shadow:5,animation:'zoom'}
  };
  function updatePlacement(clip){
    const select=get('style');
    if(!select)return;
    if(!select.querySelector('option[value=custom]')){
      const custom=new Option('Custom','custom');custom.disabled=true;select.add(custom)
    }
    select.value=clip.x===50&&clip.y===cueDefaults(clip.style).y?clip.style:'custom';
  }
  function captionEditor(box,clip,numeric,duration){
    const styles=pack('tl-styles');
    for(const [name,style] of Object.entries(typePresets)){
      const preset=action(name,null,()=>{
        checkpoint();
        const {x,y,size}=clip;
        Object.assign(clip,cueDefaults(clip.style),{x,y,size,animation:'none'},style);
        render();
      });
      preset.title='Apply '+name+' style';
      preset.dataset.style=name;styles.append(preset);
    }
    const apply=action('Apply style to all captions','copy',()=>{
      const {text,at,seconds,karaoke,...style}=clip;
      checkpoint();
      for(const c of project.captions)Object.assign(c,style);
      render();notice('Applied to '+project.captions.length+' captions.');
    },'apply-all');
    apply.disabled=project.captions.length<2;
    const swatch=(key,name)=>field(clip,key,name,{color:true});
    const font=field(clip,'font','Font',{menu:Object.fromEntries(fontList.map(f=>[f,f]))});
    const selector=font.querySelector('select');
    fillFontSelector(selector,clip);
    fontCatalog().then(()=>{if(selector.isConnected)fillFontSelector(selector,clip)});
    const browse=action('Browse & import fonts','type',()=>browseFonts(clip),'browse-fonts');
    if(clip.karaoke){
      box.append(el('p','tip',clip.animation==='none'?'Karaoke · Text color marks sung words. Changing the word count removes timing.':
        'Set Animation to None to show karaoke timing.'),
        pair(swatch('waitingColor','Upcoming words'),action('Remove timing',null,()=>{
          checkpoint();delete clip.karaoke;render()
        },'remove-karaoke')));
    }
    box.append(field(clip,'text','Caption',{multiline:true}),styles,
      pair(font,numeric('size','Size · %',2,25,.2)),browse,
      pack('tl-format',checkBox(clip,'bold','Bold'),checkBox(clip,'italic','Italic'),checkBox(clip,'box','Backdrop')),
      pack('tl-swatches',swatch('color','Text'),swatch('stroke','Stroke'),swatch('boxColor','Backdrop')),
      pair(field(clip,'style','Placement',{menu:{subtitle:'Bottom',title:'Center',top:'Top'}}),
           field(clip,'animation','Animation',{menu:animations})),
      action('Preview animation','play',()=>{
        if(clip.at>=layout().extent)return notice('Move the caption inside the video first.');
        stop();position=clip.at;previewEnd=clip.at+clip.seconds;play();
      },'preview-animation'),
      pair(numeric('x','X · %',0,100,.1),numeric('y','Y · %',0,100,.1)),apply,
      pair(numeric('outline','Outline · px',0,10,.5),numeric('shadow','Shadow · px',0,10,.5)),
      pair(numeric('at','Start · s'),duration),
      el('p','tip','Drag the text in the preview to position it. Hold Alt to bypass center snapping.'));
  }
  function previewTransition(index){
    const span=layout().spans[index];
    if(!span||!index)return notice('Place two clips on the visual track first.');
    stop();position=Math.max(0,span.at-.55);previewEnd=span.at+span.overlap+.65;play();
  }
  // Times are relative to a clip, so edits to speed or duration also retime
  // the camera. Hold the nearest pose before the first and after the last key.
  function motionAt(clip,at){
    const keys=clip.keyframes||[];
    if(!keys.length)return {zoom:100,x:50,y:50};
    const i=keys.findIndex(k=>k.at>=at);
    if(i<=0)return keys[i===0?0:keys.length-1];
    const a=keys[i-1],b=keys[i],fraction=(at-a.at)/(b.at-a.at);
    const p=clip.easing==='linear'?fraction:(1-Math.cos(fraction*Math.PI))/2;
    const lerp=name=>a[name]+(b[name]-a[name])*p;
    return {zoom:lerp('zoom'),x:lerp('x'),y:lerp('y')};
  }
  function point(at,zoom=100,x=50,y=50){return {at,zoom,x,y}}
  function motionPreset(id,zoom){
    switch(id){
      case 'push':return {name:'Push in',keyframes:[point(0),point(100,zoom??135)]};
      case 'pull':return {name:'Pull out',keyframes:[point(0,zoom??135),point(100)]};
      case 'left':return {name:'Pan left',keyframes:[point(0,zoom??145,95),point(100,zoom??145,5)]};
      case 'right':return {name:'Pan right',keyframes:[point(0,zoom??145,5),point(100,zoom??145,95)]};
      case 'reset':return {name:'Reset motion',keyframes:[]};
      default:throw Error('Choose a motion preset or specify keyframes.');
    }
  }
  let motionExpanded=false;
  function motionPanel(clip,index){
    const {spans,fps}=layout(),span=spans[index],keys=clip.keyframes||[];
    const range=Math.max(1/fps,span.length-1/fps);
    const cursor=()=>bound(round((position-span.at)*100/range),0,100);
    const time=k=>span.at+k.at*range/100;
    const panel=identify(el('details','tl-motion'),'motion');
    panel.open=motionExpanded;
    panel.ontoggle=()=>{if(panel.isConnected)motionExpanded=panel.open};
    const label=el('summary');
    label.append(iconFor('zoom'),'Pan & zoom',el('small','',keys.length?keys.length+' / 12':'Keyframes'),glyph('down'));
    const presets=pack('tl-motion-presets');
    const update=(next,key)=>{
      motionExpanded=true;checkpoint();clip.keyframes=next;
      if(key)position=time(key);
      render();
    };
    for(const id of ['push','pull','left','right']){
      const {name,keyframes}=motionPreset(id);
      const preset=action(name,null,()=>update(keyframes,keyframes[0]),'motion-'+id);
      preset.title='Set start and end keyframes · '+name;presets.append(preset);
    }
    const add=action('Add at playhead','plus',()=>{
      if(position<span.at||position>span.at+span.length)return notice('Move the playhead inside the selected clip.');
      const at=cursor(),pose=motionAt(clip,at);
      if(keys.some(k=>Math.abs(k.at-at)<.001))return notice('There is already a keyframe at this time.');
      const next=point(at,round(pose.zoom),round(pose.x),round(pose.y));
      update([...keys,next].sort((a,b)=>a.at-b.at),next);
    },'key-add');
    add.disabled=keys.length>=12;
    const preview=action('Preview','play',()=>{
      stop();position=span.at;previewEnd=span.at+span.length;play();
    },'motion-preview');
    preview.disabled=!keys.length;
    panel.append(label,presets,pair(add,preview));
    if(keys.length){
      const activeKey=keys.reduce((a,b)=>Math.abs(a.at-cursor())<=Math.abs(b.at-cursor())?a:b);
      const bar=pack('tl-motion-keys');
      for(const [i,k] of keys.entries()){
        const b=action(round(k.at)+'%',null,()=>{
          stop();position=time(k);render();get('key-'+i)?.focus({preventScroll:true});
        },'key-'+i);
        b.setAttribute('aria-pressed',String(k===activeKey));
        b.title='Keyframe '+(i+1)+' · '+clock(time(k));bar.append(b);
      }
      panel.append(bar);
      const retime=identify(el('input'),'key-time');
      Object.assign(retime,{type:'number',min:0,max:100,step:.001,value:activeKey.at});
      retime.setAttribute('aria-label','Keyframe time as percentage of clip');
      retime.onchange=()=>{
        const at=round(retime.valueAsNumber);
        if(!Number.isFinite(at)||at<0||at>100||keys.some(k=>k!==activeKey&&Math.abs(k.at-at)<.001)){
          retime.value=activeKey.at;return notice('Choose a unique position between 0 and 100%.');
        }
        const key={...activeKey,at};
        update(keys.map(k=>k===activeKey?key:k).sort((a,b)=>a.at-b.at),key);
      };
      const clockLabel=el('label','','Time · %');clockLabel.htmlFor=retime.id;
      panel.append(pair(pack('',clockLabel,retime),field(clip,'easing','Easing',{menu:{smooth:'Smooth',linear:'Linear'},fallback:'smooth'})));
      for(const [key,title] of [['zoom','Zoom'],['x','Pan X'],['y','Pan Y']]){
        const c=identify(el('input'),'key-'+key),out=el('output');
        const name=el('label','',title);name.htmlFor=out.htmlFor=c.id;
        Object.assign(c,{type:'range',min:key==='zoom'?100:0,max:key==='zoom'?400:100,step:.1,value:activeKey[key]});
        out.textContent=c.value+'%';
        let editing=false;
        c.oninput=()=>{
          if(!editing){checkpoint();editing=true}
          stop();activeKey[key]=+c.value;out.textContent=c.value+'%';
          seek(time(activeKey));changed();historyButtons();
        };
        c.onchange=c.onblur=()=>{editing=false};
        panel.append(pack('tl-motion-adjust',name,c,out));
      }
      panel.append(pair(action('Remove key',null,()=>update(keys.filter(k=>k!==activeKey)),'key-delete'),
        action('Reset motion','reset',()=>update([]),'motion-reset')));
    }
    panel.append(el('p','tip','Set zoom above 100% to pan. Select a keyframe to adjust it. Presets replace the motion path.'));
    return panel;
  }
  // Source time stays independent of project time and playback speed. Work on
  // provisional values during a pointer drag, then record a single undo step.
  function sourceTrim(clip){
    const image=kind(clip)==='img',url=mediaURL(clip);
    const film=pack('tl-film'),keep=pack('tl-keep'),strip=pack('tl-range',film,keep);
    const box=pack('tl-trimmer',strip),fields=pack('two tl-points');
    const speed=clip.speed||1;
    let source=TimelineMedia.duration(url)||0,drag;
    const start=()=>image?0:clip.trim;
    const end=()=>round(start()+clip.seconds*speed);
    const limit=()=>Math.max(source,end(),.1);
    function showFrame(t){
      const canvas=get('canvas');
      if(image||!canvas)return;
      const frame=drag.frame;
      if(!frame){
        const player=drag.frame=el('video','tl-trim-preview');
        player.muted=true;player.playsInline=true;player.preload='auto';player.hidden=true;
        player.style.objectFit=project.fit==='fill'?'cover':'contain';
        player.onseeked=()=>{player.hidden=false};
        player.onloadedmetadata=()=>{if(drag?.frame===player)showFrame(drag.time)};
        player.src=url;canvas.append(player);
      }
      drag.time=t;
      if(frame?.readyState)frame.currentTime=bound(t,0,Math.max(0,frame.duration-.001));
    }
    function releaseHandle(){
      if(drag.frame){
        drag.frame.remove();drag.frame.removeAttribute('src');drag.frame.load();
      }
      drag=null;
    }
    function paint(a=start(),b=end()){
      const total=Math.max(limit(),b);
      keep.style.left=percent(a/total);keep.style.right=percent(1-b/total);
      for(const edge of ['in','out']){
        const value=edge==='in'?a:b;
        const label=box.querySelector('[data-point='+edge+']');
        if(label)label.value=clock(Math.floor(value)).split('.')[0]+'.'+String(Math.round(value*1000)%1000).padStart(3,'0');
        const grip=box.querySelector('[data-edge='+edge+']');
        if(grip)grip.title=(edge==='in'?'Trim start':'Trim end')+' · '+round(value)+' s';
      }
      const length=box.isConnected&&get('length');
      if(length)length.textContent=round((b-a)/speed)+'s';
    }
    strip.addEventListener('timelinemetadata',event=>{
      if(event.detail?.url===url&&event.detail.duration>0&&!image){
        source=event.detail.duration;if(!drag)paint();
      }
    });
    TimelineMedia.film(film,clip,url,image);
    function adjust(edge,t){
      let a=start(),b=end();
      if(edge==='in')a=round(bound(t,Math.max(0,b-1800*speed),Math.max(0,b-.1*speed)));
      else b=round(bound(t,a+.1*speed,Math.min(a+1800*speed,image||!source?Infinity:limit())));
      return [a,b];
    }
    function commit(edge,t,refocus){
      const [a,b]=adjust(edge,t);
      if(a===start()&&b===end()){paint();return}
      checkpoint();
      clip.trim=a;clip.seconds=round(bound((b-a)/speed,.1,1800));
      const span=layout().spans[visuals().indexOf(clip)];
      position=span.at+(edge==='in'?span.overlap:Math.max(0,span.length-1/layout().fps));
      render();
      if(refocus)get(refocus)?.focus({preventScroll:true});
    }
    for(const edge of image?['out']:['in','out']){
      const input=edge==='in',title=image?'Duration':input?'Start':'End';
      const grip=action('Trim '+title.toLowerCase(),null,null,'grip-'+edge,true);
      grip.dataset.edge=edge;
      grip.onpointerdown=e=>{
        if(e.button!==0||drag||upload)return;
        stop();grip.setPointerCapture(e.pointerId);
        const original=input?start():end();
        drag={x:e.clientX,original,t:original,scale:limit()/strip.getBoundingClientRect().width,id:e.pointerId};
      };
      grip.onpointermove=e=>{
        if(!drag||drag.id!==e.pointerId)return;
        drag.t=drag.original+(e.clientX-drag.x)*drag.scale;
        const [a,b]=adjust(edge,drag.t);
        paint(a,b);
        showFrame(input?a:b-speed/layout().fps);
      };
      grip.onpointerup=e=>{
        if(!drag||drag.id!==e.pointerId)return;
        const {t}=drag;releaseHandle();commit(edge,t);
      };
      grip.onlostpointercapture=()=>{if(drag){releaseHandle();paint()}};
      grip.onkeydown=e=>{
        if(['ArrowLeft','ArrowRight'].includes(e.key)){
          e.stopPropagation();e.preventDefault();
          commit(edge,(input?start():end())+(e.key==='ArrowLeft'?-1:1)*speed/layout().fps,'grip-'+edge);
        }
      };
      keep.append(grip);
      const control=el('output');control.dataset.point=edge;
      const nudge=direction=>{
        const id=edge+(direction<0?'-less':'-more');
        return action(title+(direction<0?' one frame earlier':' one frame later'),direction<0?'less':'plus',
          ()=>commit(edge,(input?start():end())+direction*speed/layout().fps,id),id,true);
      };
      fields.append(pack('tl-point',el('span','',title),pack('tl-step',nudge(-1),control,nudge(1))));
    }
    if(image)fields.classList.add('tl-still');
    box.append(fields);
    box.refresh=()=>paint();paint();
    return box;
  }

  function inspectAt(node){
    if(!node)return;
    const pane=$('extra');
    if(pane.scrollHeight>pane.clientHeight)
      pane.scrollTop+=node.getBoundingClientRect().top-pane.getBoundingClientRect().top-
        (node.closest('.tl-inspector')&&pane.clientHeight>=210?52:10);
    else node.scrollIntoView({block:'nearest'});
  }

  function editText(clip){
    const span=layout().spans.find(s=>s.item===clip);
    const t=position>=span.at&&position<span.at+span.length?position:span.at+span.overlap;
    const cue=project.captions.find(c=>c.at<=t&&c.at+c.seconds>t)||
      project.captions.find(c=>c.at>=span.at&&c.at<span.at+span.length);
    if(cue){focusClip(cue);get('text')?.focus()}
    else{position=t;addTitle()}
  }

  function inspector(){
    if(!selected)return pack('tl-start',el('h3','','Clip inspector'),el('p','tip',
      visuals().length||sound().length||project.captions.length?'Select a clip to trim, move or style it.':
        'Drop media onto the preview or timeline. Select a clip to trim it, adjust its look or add text.'));
    const clip=selected,list=lane(clip),idx=list.indexOf(clip);
    const isTitle=list===project.captions, isVisual=list===visuals();
    const head=pack('tl-selected',iconFor(isTitle?'type':isVisual?'film':'music'),
      el('span','',isTitle?'Caption '+(idx+1)+' of '+list.length:clip.name));
    const prev=action('Previous caption','left',()=>focusClip(list[idx-1]),null,true);
    const next=action('Next caption','right',()=>focusClip(list[idx+1]),null,true);
    if(isVisual){
      prev.title='Move earlier';next.title='Move later';prev.setAttribute('aria-label',prev.title);next.setAttribute('aria-label',next.title);
      prev.onclick=()=>move(clip,idx-1);next.onclick=()=>move(clip,idx+1);
    }
    prev.disabled=idx===0;next.disabled=idx===list.length-1;
    if(isTitle)head.append(prev,next);
    const actions=pack('tl-item-actions',action('Duplicate','copy',()=>{
      if(list.length>=(isTitle?2000:isVisual?24:8))return notice('Track limit reached.');
      checkpoint();const clone={...clip};
      if(clip.keyframes)clone.keyframes=clip.keyframes.map(k=>({...k}));
      if(!isVisual)clone.at=round(clip.at+clip.seconds);
      list.splice(idx+1,0,clone);focusClip(clone);
    },'duplicate',true),action('Remove','trash',()=>{
      checkpoint();list.splice(idx,1);selected=list[idx]||list[idx-1]||null;render();
    },'remove',true));
    if(isVisual){
      head.replaceChild(el('b','tl-index',String(idx+1).padStart(2,'0')),head.firstChild);
      head.append(identify(el('small','',round(clip.seconds)+'s'),'length'));
    }
    head.title=clip.name||'Caption';
    head.append(actions);
    const box=pack('tl-inspector',head);
    const numeric=(key,label,min=0,max=1800,step=.01)=>field(clip,key,label,{numeric:true,min,max,step});
    const duration=numeric('seconds','Duration · s',isTitle?.05:.1);
    if(isTitle){showText=true;captionEditor(box,clip,numeric,duration);return box}
    const still=kind(clip)==='img';
    const speeds=[.25,.5,.75,1,1.25,1.5,2,3,4];
    if(Number.isFinite(clip.speed)&&clip.speed>=.25&&clip.speed<=4&&!speeds.includes(clip.speed))
      speeds.push(clip.speed);
    const speed=field(clip,'speed','Speed',{menu:speeds.sort((a,b)=>a-b).map(v=>[v,v+'×'])});
    if(isVisual){
      const look=field(clip,'look','Color look',{menu:looks});
      const trim=sourceTrim(clip),tabs=pack('tl-jump');
      const jump=(title,fn)=>{
        const b=action(title,null,fn,'tab-'+title.toLowerCase());
        if(title!=='Text')b.setAttribute('aria-pressed',String(title==='Trim'));
        return b;
      };
      tabs.append(jump('Trim',()=>$('extra').scrollTop=0),
        jump('Look',()=>{inspectAt(look);get('look').focus({preventScroll:true})}),
        jump('Motion',()=>{get('motion').open=true;inspectAt(get('motion'))}),
        jump('Text',()=>editText(clip)));
      prev.append('Earlier');next.append('Later');
      prev.className=next.className='small';
      const reorder=pack('two tl-order',prev,next);
      box.append(tabs,trim,reorder);
      if(still)box.append(pair(duration,look));
      else box.append(pair(numeric('trim','Trim start · s',0,86400),duration),pair(speed,look),volumeControl(clip));
    }else{
      box.append(volumeControl(clip),pair(numeric('at','Start · s'),duration),pair(numeric('trim','Trim start · s',0,86400),speed),
        pair(field(clip,'role','Track role',{menu:{dialogue:'Dialogue',music:'Music',effects:'Effects'}}),
             checkBox(clip,'clean','Denoise audio')));
    }
    box.append(pair(numeric('fadeIn','Fade in · s',0,15,.05),numeric('fadeOut','Fade out · s',0,15,.05)));
    if(isVisual)box.append(motionPanel(clip,idx));
    if(isVisual&&idx){
      const incoming=field(clip,'transition','Incoming transition',{id:'incoming',fallback:'inherit',
        menu:{inherit:'Use default',...transitions}});
      const overlap=field(clip,'overlap','Overlap · s',{id:'incoming-overlap',numeric:true,min:.1,max:2,step:.05,fallback:project.overlap});
      overlap.querySelector('input').disabled=!clip.transition||['cut','inherit'].includes(clip.transition);
      box.append(pair(incoming,overlap),action('Preview transition','play',()=>previewTransition(idx),'preview-transition'));
    }
    return box;
  }
  function mount(){
    fontCatalog();
    const panel=identify(el('div','fields'),'settings');
    const input=identify(el('input'),'import');input.type='file';input.multiple=true;input.hidden=true;
    input.accept=fileTypes.visual+','+fileTypes.audio;
    input.onchange=()=>{imports([...input.files]);input.value=''};
    const subs=identify(el('input'),'srt');subs.type='file';subs.accept='.srt';subs.hidden=true;
    subs.onchange=async()=>{
      const f=subs.files[0];subs.value='';if(!f)return;
      if(f.size>3*1024*1024)return notice('Choose a subtitle file under 3 MB.');
      try{addSRT(await f.text())}catch(e){notice(e.message)}
    };
    const browse=action('Add media','plus',()=>input.click(),'browse');
    const pick=action('Library','grid',libraryPick,'library');
    const saveSRT=action('Save SRT','downFile',exportSRT,'save-srt',true);saveSRT.disabled=!project.captions.length;
    const common=pack('tl-common',dropTarget(pack('tl-source',browse,pick)),
      action('Title','type',addTitle,'title'),action('Auto captions','speech',transcribe,'auto-captions'),
      action('Audio tools','audio',()=>{
        if(upload)return notice('Finish importing media first.');
        stop();
        const original=save(),before=JSON.stringify(original);
        TimelineAudio.open(original,visuals().indexOf(selected),sound().indexOf(selected),draft=>{
          if(!onScreen()||JSON.stringify(save())!==before)throw Error('The timeline changed. Reopen Audio tools to try again.');
          applyDraft(draft)
        });
      },'audio-tools'),action('Settings','sliders',()=>inspectAt(get('preset').closest('.select').parentElement),'settings-link'));
    common.querySelector('#timeline-audio-tools').title='Beat sync · Smart audio · Trim silence';
    const back=action('Back to timeline','left',()=>choose(null),'resume');
    back.hidden=true;
    panel.append(input,subs,back,common,inspector(),
      pack('tl-subtitles',action('Import SRT',null,()=>subs.click(),'load-srt'),saveSRT));
    const select=(key,title,menu)=>field(project,key,title,{menu});
    if(window.StudioKit)panel.append(pair(
      action('Brand kit','type',()=>{stop();StudioKit.open('brand')},'brand'),
      action('Social cut','film',()=>{stop();StudioKit.open('cuts')},'social')),
      action('Lyrics & karaoke','music',()=>{stop();StudioKit.open('lyrics')},'lyrics'));
    const options=Object.fromEntries(Object.entries(presets).map(([k,v])=>[k,v[0]]));
    panel.append(el('h3','tl-project','Project settings'),select('preset','Publishing preset',options));
    const transition=select('transition','Default transition',transitions);
    const overlap=field(project,'overlap','Overlap · s',{numeric:true,min:.1,max:2,step:.05});
    overlap.querySelector('input').disabled=project.transition==='cut';
    panel.append(pair(transition,overlap));
    if(visuals().length>1&&project.transition!=='cut'){
      const apply=action('Apply to every cut','transition',()=>{
        checkpoint();
        for(const clip of visuals()){delete clip.transition;delete clip.overlap}
        render();previewTransition(1);
      },'transition-all');
      panel.append(pair(action('Preview','play',()=>previewTransition(1),'preview-default'),apply));
    }
    const more=el('details','tl-more');more.open=detailsOpen||project.preset==='custom';
    more.ontoggle=()=>{if(more.isConnected)detailsOpen=more.open};
    const label=el('summary');label.append(glyph('sliders'),'Output & enhancements',glyph('down'));
    const rate=select('fps','Frame rate',{24:'24 fps',25:'25 fps',30:'30 fps',60:'60 fps'});
    if(project.interpolate){rate.querySelector('select').disabled=true;rate.querySelector('select').value='60'}
    more.append(label,field(project,'prompt','Library title'),
      pair(select('ratio','Aspect ratio',{wide:'16:9',tall:'9:16',square:'1:1'}),select('export','Size',{'720':'720p',hd:'1080p',uhd:'4K UHD'})),
      pair(select('fit','Frame edges',{fit:'Fit',fill:'Fill & crop'}),rate),
      pack('tl-effects',checkBox(project,'sharpen','Sharpen'),checkBox(project,'denoise','Denoise'),
        checkBox(project,'stabilize','Stabilize'),checkBox(project,'interpolate','Smooth to 60 fps')),
      el('p','tip','Enhancements and audio cleanup apply on export. Motion interpolation can take several minutes per clip.'));
    panel.append(more);
    $('extra').replaceChildren(panel);
    commonBar=common;
    itemActions=panel.querySelector('.tl-item-actions');
    const pane=$('extra');
    pane.onscroll=()=>{
      if(!panel.isConnected||!get('tab-trim'))return;
      const limit=pane.getBoundingClientRect().top+68;
      const which=get('motion').getBoundingClientRect().top<limit?'motion':
        get('look').getBoundingClientRect().top<limit+28?'look':'trim';
      for(const id of ['trim','look','motion'])get('tab-'+id).setAttribute('aria-pressed',String(id===which));
    };
    if(project.captions.includes(selected))updatePlacement(selected);
  }

  // Playback uses a single playhead for all native players. Do not keep sounds
  // alive when navigating away or switching from the editor to a render result.
  function stop(){
    if(raf)cancelAnimationFrame(raf);raf=0;playing=false;
    previewEnd=Infinity;
    for(const p of previewNodes.values())p.pause?.();
    if(get('play')){get('play').replaceChildren(iconFor('play'));get('play').title='Play';get('play').setAttribute('aria-label','Play')}
  }
  function seek(t){
    position=bound(t,0,layout().extent);
    draw();
  }
  function play(){
    if(playing)return stop();
    startAudio();
    const {extent}=layout();
    if(position>=extent-.005)position=0;
    let last=performance.now();playing=true;
    get('play').replaceChildren(iconFor('pause'));get('play').title='Pause';get('play').setAttribute('aria-label','Pause');
    function tick(now){
      if(!onScreen()||document.hidden||!playing)return stop();
      position=Math.min(extent,previewEnd,position+Math.max(0,now-last)/1000);last=now;
      draw();
      if(position>=extent||position>=previewEnd){stop();draw();return}
      raf=requestAnimationFrame(tick);
    }
    tick(last);
  }
  let audioContext;
  const gains=new WeakMap(), meters=new WeakMap();
  let duckGain=1,duckMark=0;
  const samples=new Float32Array(1024);
  function musicGain(){
    const amount={gentle:.48,balanced:.77,deep:.95}[project.duckLevel]||0;
    if(!playing||!amount)return duckGain=1;
    let peak=0;
    for(const [item,player] of previewNodes){
      const meter=meters.get(player);
      if(!meter||item.muted||player.paused||['music','effects'].includes(item.role))continue;
      meter.getFloatTimeDomainData(samples);
      let energy=0;
      for(const s of samples)energy+=s*s;
      peak=Math.max(peak,Math.sqrt(energy/samples.length));
    }
    const now=performance.now(),dt=Math.min(100,now-duckMark);
    duckMark=now;
    const target=1-amount*(1-Math.min(1,(.024/Math.max(.024,peak))**.875));
    duckGain+=(target-duckGain)*(1-Math.exp(-dt/(target<duckGain?18:320)));
    return duckGain
  }
  function startAudio(){
    try{
      const Audio=window.AudioContext||window.webkitAudioContext;
      if(!audioContext&&Audio)audioContext=new Audio();
      audioContext?.resume().catch(()=>{});
    }catch{/* Native media volume remains available. */}
  }
  function disconnect(p){
    if(p.parentElement?.classList.contains('tl-camera'))p.parentElement.remove();
    p.pause?.();gains.get(p)?.disconnect();gains.delete(p);p.remove();
  }
  function releasePreview(){
    stop();
    for(const node of previewNodes.values())disconnect(node);
    previewNodes.clear();captionNodes.clear();
  }
  function mix(p,level){
    if(audioContext&&!gains.has(p)){
      try{
        const gain=audioContext.createGain();
        audioContext.createMediaElementSource(p).connect(gain).connect(audioContext.destination);
        gains.set(p,gain);
        const meter=audioContext.createAnalyser();
        meter.fftSize=samples.length;gain.connect(meter);meters.set(p,meter);
      }catch{/* Some codecs only support native playback. */}
    }
    const gain=gains.get(p);
    p.muted=level===0;
    p.volume=gain?1:bound(level,0,1);
    if(gain)gain.gain.value=level;
  }

  // Cache small deterministic alpha maps, never full-resolution video frames.
  // Each map can be used on an image or a playing video without reading its pixels.
  const masks=new Map();
  function cutMask(effect,p){
    const step=Math.round(p*96),key=effect+step;
    if(masks.has(key))return masks.get(key);
    p=step/96;
    const strip=effect==='hlslice'||effect==='vertopen';
    const w=strip?512:96,h=strip?1:96;
    const tile=el('canvas');tile.width=w;tile.height=h;
    const ctx=tile.getContext('2d'),image=ctx.createImageData(w,h);
    const smooth=t=>(t=bound(t,0,1),t*t*(3-2*t));
    for(let i=0;i<w*h;i++){
      const x=(i%w+.5)/w,y=(Math.floor(i/w)+.5)/h;
      let alpha;
      if(effect==='dissolve'){
        const seed=Math.sin(i*12.9898+78.233)*43758.5453;
        alpha=Number(seed-Math.floor(seed)<p);
      }else if(effect==='diagtl')alpha=smooth(2*p-1+x*y);
      else if(effect==='vertopen')alpha=smooth(2*(p-Math.abs(x-.5)));
      else alpha=Number((x*10)%1<smooth((x+1.4*p-1)/.4));
      image.data[4*i+3]=Math.round(255*alpha);
    }
    ctx.putImageData(image,0,0);
    const url='url("'+tile.toDataURL()+'")';
    masks.set(key,url);
    return url;
  }
  function directionalBlur(canvas,width){
    let blur=get('streak');
    if(!blur){
      const svg=el('div','tl-streak');
      svg.innerHTML='<svg width="0" height="0" aria-hidden="true"><defs><filter id="tl-streak-blur" color-interpolation-filters="sRGB"><feGaussianBlur id="timeline-streak" edgeMode="duplicate"/></filter></defs></svg>';
      canvas.append(svg);blur=get('streak');
    }
    blur.setAttribute('stdDeviation',width+' 0');
  }
  function animateCut(node,effect,p,incoming,source=node){
    const css=node.style,off=1-p;
    if(incoming&&['diagtl','hlslice','dissolve','vertopen'].includes(effect)){
      css.maskImage=cutMask(effect,p);
      css.maskSize=effect==='dissolve'?'96px 96px':'100% 100%';
    }
    if(effect==='hblur'||effect==='fadegrays'){
      if(incoming)css.opacity=p;
      const strength=Math.min(p,off)*2;
      if(effect==='hblur'){
        directionalBlur(node.parentElement,node.clientWidth*.012*strength);
        css.filter+=' url(#tl-streak-blur)';
      }else css.filter+=' grayscale('+strength+')';
    }
    if(effect==='squeezeh'&&!incoming){
      css.zIndex=30;css.transform='scaleY('+off+')';
    }
    if(effect==='wipetr'&&!incoming){
      css.zIndex=30;css.clipPath='inset(0 0 '+percent(p)+' '+percent(p)+')';
    }
    if(effect==='rectcrop'){
      css.clipPath='inset('+percent(Math.min(p,off))+')';
      css.opacity=Number(incoming===(p>=.5));
    }
    if(effect==='hlwind'&&incoming){
      const edges=['100% 0'];
      for(let row=0;row<128;row++){
        const left=percent(bound(1.2*off-.2*((row*37)%97)/97,0,1));
        edges.push(left+' '+percent(row/128),left+' '+percent((row+1)/128));
      }
      css.clipPath='polygon('+edges.join(',')+',100% 100%)';
    }
    if(effect==='fade'&&incoming)css.opacity=p;
    if(effect==='fadeblack'||effect==='fadewhite'){
      css.opacity=Math.max(0,incoming?2*p-1:1-2*p);
      node.parentElement.style.backgroundColor=effect==='fadeblack'?'black':'white';
    }
    if(incoming&&effect.startsWith('wipe')){
      const edge={wipeleft:3,wiperight:1,wipeup:0,wipedown:2}[effect];
      css.clipPath='inset('+[0,1,2,3].map(i=>i===edge?percent(off):'0').join(' ')+')';
    }
    if(effect.startsWith('slide')||effect.startsWith('smooth')){
      const move=effect.startsWith('smooth')?p*p*(3-2*p):p;
      const sign=effect.endsWith('left')||effect.endsWith('up')?-1:1;
      const axis=effect.endsWith('left')||effect.endsWith('right')?'X':'Y';
      css.transform='translate'+axis+'('+percent(sign*(move-(incoming?1:0)))+')';
    }
    if(effect==='circleopen'&&incoming)css.clipPath='circle('+percent(p*.72)+' at center)';
    if(effect==='circleclose'&&!incoming){
      css.clipPath='circle('+percent(off*.72)+' at center)';css.zIndex=30;
    }
    if(effect==='radial'&&incoming)css.maskImage='conic-gradient(black '+percent(p)+',transparent 0)';
    if(effect==='zoomin'){
      if(incoming)css.opacity=p;
      else css.transform='scale('+(1+p*1.4)+')';
    }
    if(effect==='pixelize'){
      const pixels=get('pixels'),factor=1+Math.round(Math.sin(Math.PI*p)*52);
      css.opacity=incoming?p:1;
      if((incoming&&p<.5)||(!incoming&&p>=.5)||!pixels)return;
      const w=source.videoWidth||source.naturalWidth,h=source.videoHeight||source.naturalHeight;
      if(!w||!h)return;
      const width=pixels.width=Math.max(1,Math.round(pixels.clientWidth/factor));
      const height=pixels.height=Math.max(1,Math.round(pixels.clientHeight/factor));
      const ctx=pixels.getContext('2d');
      const ratio=(project.fit==='fill'?Math.max:Math.min)(width/w,height/h);
      ctx.filter=css.filter;ctx.fillRect(0,0,width,height);
      const m=source._motion;
      if(m){ctx.translate((1-m.zoom/100)*width*m.x/100,(1-m.zoom/100)*height*m.y/100);ctx.scale(m.zoom/100,m.zoom/100)}
      ctx.drawImage(source,(width-w*ratio)/2,(height-h*ratio)/2,w*ratio,h*ratio);
      pixels.style.visibility='visible';
    }
  }
  function attachDrag(cue,node){
    node.onpointerdown=e=>{
      if(e.button!==0)return;
      e.preventDefault();stop();selected=cue;
      const canvas=get('canvas'),rect=canvas.getBoundingClientRect();
      const x=cue.x,y=cue.y,startX=e.clientX,startY=e.clientY;
      node.setPointerCapture(e.pointerId);let moved=false;
      node.classList.add('dragging');
      const axis=(v,alt)=>snap&&!alt&&Math.abs(v-50)<1.2?50:Math.round(bound(v,0,100)*10)/10;
      node.onpointermove=event=>{
        if(!moved){checkpoint();moved=true}
        cue.x=axis(x+(event.clientX-startX)*100/rect.width,event.altKey);
        cue.y=axis(y+(event.clientY-startY)*100/rect.height,event.altKey);
        canvas.classList.toggle('tl-guide-x',cue.x===50);canvas.classList.toggle('tl-guide-y',cue.y===50);
        node.style.left=cue.x+'%';node.style.top=cue.y+'%';
        if(get('x')){get('x').value=cue.x;get('y').value=cue.y}
      };
      node.onlostpointercapture=()=>{
        node.onpointermove=null;node.onlostpointercapture=null;
        render();$('extra').scrollTop=0;
      };
    };
  }
  // Normalized time, scale X, scale Y and rotation in CSS degrees.
  const poses={
    stamp:[[0,145,145,-9],[.57,94,94,2],[1,100,100,0]],
    swing:[[0,100,100,16],[.48,100,100,-6],[.79,100,100,2],[1,100,100,0]],
    elastic:[[0,45,128,0],[.51,115,88,0],[.77,95,105,0],[1,100,100,0]],
    pulse:[[0,100,100,0],[.22,111,111,0],[.48,100,100,0],[.68,105,105,0],[1,100,100,0]]
  };
  function animateTitle(node,cue,time,canvas){
    const motion=cue.animation,css=node.style;
    if(motion==='words'){
      if(!node.firstElementChild){
        node.replaceChildren(...cue.text.split(/(\s+)/u).map(t=>t.trim()?el('span','',t):t));
      }
      const count=node.childElementCount,progress=playing?time/Math.min(2,cue.seconds*.58):1;
      for(let i=0;i<count;i++)node.children[i].style.opacity=i<=progress*count?1:0;
      return;
    }
    const curve=poses[motion];
    if(!curve&&!['flip','focus','wipe','drift','tracking'].includes(motion))return;
    const span=Math.min(.46,cue.seconds*.36),t=playing?Math.min(1,time/span):1;
    const remaining=1-Math.pow(t,.65);
    css.opacity=playing?bound(Math.min(motion==='wipe'?1:time/(span*.42),(cue.seconds-time)/(span*.32)),0,1):1;
    if(curve){
      const progress=motion==='pulse'&&playing?Math.min(1,time/Math.min(.95,cue.seconds*.68)):t;
      const i=Math.max(1,curve.findIndex(k=>k[0]>=progress));
      const a=curve[i-1],b=curve[i],p=(progress-a[0])/(b[0]-a[0]);
      const mix=k=>a[k]+p*(b[k]-a[k]);
      css.transform='rotate('+mix(3)+'deg) scale('+mix(1)/100+','+mix(2)/100+')';
    }else if(motion==='focus'){
      css.filter='blur('+(remaining*.011*Math.min(canvas.clientWidth,canvas.clientHeight))+'px)';
      css.transform='scale('+(1+.1*remaining)+')';
    }else if(motion==='flip'){
      css.transform='perspective(12em) rotateX('+(-76*remaining)+'deg)';
    }else if(motion==='tracking'){
      const longest=Math.max(1,...cue.text.split('\n').map(s=>Array.from(s).length));
      css.letterSpacing='min('+(.22*remaining)+'em,'+(16*remaining/longest)+'cqw)';
    }else if(motion==='drift'){
      const p=playing?2*time/cue.seconds-1:0;
      css.transform='translate('+(.42*p)+'em,'+(-.18*p)+'em)';
    }else if(motion==='wipe'){
      const shown=.5+(t-cue.x/100)*canvas.clientWidth/Math.max(1,node.offsetWidth);
      css.clipPath=t>=1?'none':'inset(0 '+percent(bound(1-shown,0,1))+' 0 0)';
    }
  }
  function drawCue(cue,now,canvas){
    let caption=captionNodes.get(cue);
    if(!caption){
      caption=el('span','tl-cue',cue.text);canvas.append(caption);captionNodes.set(cue,caption);
      const color=(v,fallback)=>v==='transparent'?v:/^#[0-9a-f]{6}$/i.test(v)?v:fallback;
      const scaled=n=>'calc(min(1cqw, 1cqw / var(--tl-ratio)) * '+n+')';
      const x=scaled((+cue.shadow||0)/10.8);
      Object.assign(caption.style,{
        left:cue.x+'%',top:cue.y+'%',fontFamily:previewFont(cue.font),
        fontSize:scaled(+cue.size||5.6),fontWeight:cue.bold?700:400,fontStyle:cue.italic?'italic':'normal',
        color:color(cue.color,'#ffffff'),backgroundColor:cue.box&&cue.boxColor!=='transparent'?color(cue.boxColor,'#000000')+'cc':'transparent',
        webkitTextStroke:scaled((+cue.outline||0)/10.8*2)+' '+color(cue.stroke,'#000000'),
        textShadow:cue.shadow?[x,x,x,'#0009'].join(' '):'none'
      });
      caption.title='Drag to move text';attachDrag(cue,caption);
    }
    caption.classList.toggle('tl-chosen',cue===selected&&!playing);
    const local=now-cue.at,span=Math.min(.22,cue.seconds*.35);
    if(cue.karaoke&&cue.animation==='none'){
      if(!caption.childElementCount){
        const parts=cue.text.split(/(\s+)/);
        caption.replaceChildren(...parts.map(w=>!w||/^\s+$/.test(w)?document.createTextNode(w):el('span','tl-lyric',w)));
      }
      const waiting=/^#[0-9a-f]{6}$/i.test(cue.waitingColor)||cue.waitingColor==='transparent'?cue.waitingColor:'#ffffff';
      for(let i=0;i<caption.children.length;i++)
        caption.children[i].style.color=local+1e-6>=cue.karaoke[i]*cue.seconds?'inherit':waiting;
    }
    const fade=playing?Math.min(1,local/span,(cue.seconds-local)/span):1;
    const p=playing?Math.min(1,local/span):1,off=1-p;
    caption.style.opacity=['rise','fade','slide','drop','zoom'].includes(cue.animation)?fade:1;
    caption.style.transform=({
      rise:'translateY('+percent(off*.6)+')',drop:'translateY('+percent(-off)+')',
      slide:'translateX('+percent(-off*.45)+')',pop:'scale('+(.8+.2*p)+')',
      zoom:'scale('+(1+off*.65)+')',
      bounce:'scale('+(!playing?1:local<span?.72+.43*p:1.15-.15*Math.min(1,local/span-1))+')',
      spin:'rotate('+(-35*off)+'deg) scale('+(.6+.4*p)+')'
    })[cue.animation]||'none';
    animateTitle(caption,cue,local,canvas);
    if(cue.animation==='typewriter'){
      const chars=Array.from(cue.text);
      caption.textContent=playing?chars.slice(0,Math.ceil(chars.length*local/Math.min(2.4,cue.seconds*.65))).join(''):cue.text;
    }
  }
  function draw(){
    const canvas=get('canvas');
    if(!canvas)return;
    const {spans,extent,fps}=layout();
    const now=bound(position,0,Math.max(0,extent-.0001)), visible=new Set();
    canvas.style.backgroundColor='';
    get('pixels').style.visibility='hidden';
    const attenuation=musicGain();
    const sync=(item,local,length,index=-1)=>{
      visible.add(item);
      const src=kind(item),span=spans[index],next=index<0?null:spans[index+1];
      let player=previewNodes.get(item);
      if(!player){
        player=el(src);
        player.onerror=()=>{if(player.isConnected)get('tag-preview').hidden=false};
        if(src==='img'){
          player.alt=item.name;
          player.onload=()=>{if(!playing&&player.isConnected)draw()};
        }else{player.playsInline=true;player.preload='auto'}
        player.src=mediaURL(item);
        canvas.append(span&&item.keyframes?.length?pack('tl-camera',player):player);
        previewNodes.set(item,player);
      }
      const fi=Math.min(length/2,item.fadeIn||0),fo=Math.min(length/2,item.fadeOut||0);
      const env=(a,b)=>Math.min(1,a?local/a:1,b?(length-local)/b:1);
      if(span){
        // The crop moves inside a fixed frame. A transition acts on that
        // frame as a whole so its mask never pans with the picture.
        const layer=item.keyframes?.length?player.parentElement:player;
        player.style.objectFit=project.fit==='fill'?'cover':'contain';
        if(layer!==player){
          const m=player._motion=motionAt(item,bound(100*local/Math.max(1/fps,length-1/fps),0,100));
          const scale=m.zoom/100;
          player.style.transform='translate('+(1-scale)*m.x+'%,'+(1-scale)*m.y+'%) scale('+scale+')';
        }
        Object.assign(layer.style,{
          backgroundColor:'#000',opacity:1,zIndex:index+1,clipPath:'none',maskImage:'none',maskSize:'auto',transform:'none',
          filter:(effects[item.look]==='none'?'':effects[item.look]||'')+' brightness('+env(fi,fo)+')'
        });
        if(local<span.overlap)animateCut(layer,transitionOf(item),local/span.overlap,true,player);
        if(next&&length-local<next.overlap)animateCut(layer,transitionOf(next.item),1-(length-local)/next.overlap,false,player);
      }
      if(src==='img')return;
      const gain=env(Math.max(fi,span?.overlap||0),Math.max(fo,next?.overlap||0));
      mix(player,item.muted||project.muted?0:gain*item.volume*project.masterVolume/10000*(item.role==='music'?attenuation:1));
      player.playbackRate=item.speed;
      const t=Math.min(local*item.speed+item.trim,player.duration||Infinity);
      if(Number.isFinite(t)&&Math.abs(player.currentTime-t)>(playing?.18:.012))player.currentTime=t;
      if(playing&&player.paused&&!player.ended)player.play().catch(()=>{});
      if(!playing&&!player.paused)player.pause();
    };
    for(const [index,{item,at,length}] of spans.entries()){
      const local=now-at;
      if(local>=0&&local<length)sync(item,local,length,index);
    }
    for(const track of sound()){
      const local=now-track.at;
      if(local>=0&&local<track.seconds)sync(track,local,Math.min(track.seconds,extent-track.at));
    }
    for(const [item,p] of previewNodes)if(!visible.has(item)){disconnect(p);previewNodes.delete(item)}
    for(const [item,caption] of captionNodes)if(now<item.at||now>=item.at+item.seconds){
      caption.remove();captionNodes.delete(item);
    }
    for(const cue of project.captions)if(now>=cue.at&&now<cue.at+cue.seconds)drawCue(cue,now,canvas);
    get('seek').value=position;
    get('time').textContent=clock(position)+' / '+clock(extent);
    get('playhead').style.left=percent(position/extent);
    get('locator').style.left=percent(position/extent);
    get('overview').value=position;
    get('overview').setAttribute('aria-valuetext',clock(position));
    if(zoom>1&&playing){
      const x=get('playhead').offsetLeft,t=get('tracks'),width=t.clientWidth-t.querySelector('.tl-axis').offsetLeft;
      if(x>t.scrollLeft+width-22||x<t.scrollLeft)t.scrollLeft=Math.max(0,x-width*.2);
    }
  }

  function snapTime(t,scale,skip,off){
    if(off||!snap)return t;
    const {spans,extent}=layout();
    let distance=7*scale,result=t;
    const test=n=>{if(Math.abs(n-t)<distance){result=n;distance=Math.abs(n-t)}};
    test(0);test(extent);test(position);
    for(const span of spans)if(span.item!==skip){test(span.at);test(span.at+span.length)}
    for(const c of [...sound(),...project.captions])if(c!==skip){test(c.at);test(c.at+c.seconds)}
    return result;
  }
  function dragClip(button,item,lane,role,at,length,spans,extent){
    button.onpointerdown=e=>{
      if(e.button!==0)return;
      stop();
      const rect=lane.getBoundingClientRect(),start=e.clientX;
      const side=e.target.dataset.side,units=extent/rect.width;
      const min=role==='captions'?.05:.1;
      let moved=false,value,destination;
      button.setPointerCapture(e.pointerId);
      button.onpointermove=ev=>{
        if(!moved&&Math.abs(ev.clientX-start)<3)return;
        moved=true;button.classList.add('dragging');
        const delta=(ev.clientX-start)*units;
        const align=t=>snapTime(t,units,item,ev.altKey);
        if(side==='right'){
          value=round(bound(align(at+length+delta)-at,min,1800));
          button.style.width=percent(value/extent);
        }else if(side==='left'){
          const source=item.name&&kind(item)!=='img'?-item.trim/item.speed:-at;
          value=round(bound(align(at+delta)-at,Math.max(-at,source),length-min));
          button.style.left=percent((at+value)/extent);button.style.width=percent((length-value)/extent);
        }else if(role==='visual'){
          destination=spans.findIndex(s=>s.at+s.length>(ev.clientX-rect.left)*units);
          if(destination<0)destination=spans.length-1;
          button.style.transform='translateX('+percent(delta/length)+')';
          lane.querySelectorAll('.tl-block').forEach((b,i)=>b.classList.toggle('tl-target',i===destination));
        }else{
          value=round(bound(align(at+delta),0,Math.max(0,extent-min)));
          button.style.left=percent(value/extent);
        }
      };
      button.onpointercancel=()=>{moved=false;render()};
      button.onlostpointercapture=()=>{
        button.onpointermove=null;button.onlostpointercapture=null;
        if(!moved)return;
        if(!side&&role==='visual'){
          if(visuals()[destination]===item)return focusClip(item);
          return move(item,destination);
        }
        checkpoint();
        if(side==='right')item.seconds=value;
        else if(side==='left'){
          item.seconds=round(length-value);
          if(role!=='visual')item.at=round(at+value);
          if(item.name&&kind(item)!=='img')item.trim=round(Math.max(0,item.trim+value*item.speed));
        }else item.at=value;
        focusClip(item);
      };
    };
  }
  function markTime(ruler,extent){
    const divisions=8*zoom;
    ruler.replaceChildren();
    for(let i=0;i<=divisions;i++){
      const t=i*extent/divisions;
      const tick=el('span','',extent/divisions<.1?t.toFixed(3)+'s':clock(t).replace(/\.0$/,''));
      tick.style.left=percent(i/divisions);ruler.append(tick);
    }
    ruler.style.backgroundSize=percent(1/(divisions*5))+' 5px';
  }
  function makeTracks(){
    const {spans,extent}=layout();
    const tracks=identify(el('div','tl-tracks'),'tracks');
    const ruler=pack('tl-ruler');
    markTime(ruler,extent);
    const axis=pack('tl-axis',ruler,identify(el('b','tl-head'),'playhead'));
    const keys=pack('tl-keys',el('span','','Time'));
    const timeline=pack('tl-lines',keys,axis);
    timeline.style.minWidth=percent(zoom);
    function row(symbol,name,entries,role){
      const label=el('span','tl-key-'+role);label.title=name;label.setAttribute('aria-label',name);
      label.append(iconFor(symbol),el('em','',name));
      const lane=pack('tl-lane tl-'+role);
      for(const [index,{item,at,length}] of entries.entries()){
        const text=item.name||item.text;
        const b=button('',e=>{
          if(role!=='sound'||!e.detail)return focusClip(item);
          const rect=lane.getBoundingClientRect();
          selected=item;position=bound((e.clientX-rect.left)/rect.width*extent,at,at+length);
          render();$('extra').scrollTop=0;
        },'tl-block');
        b.setAttribute('aria-pressed',item===selected);
        b.title=text+' · '+clock(at)+' – '+clock(at+length);
        b.setAttribute('aria-label',name+' '+(index+1)+' '+text);
        b.style.left=percent(bound(at/extent,0,.995));
        b.style.width=percent(Math.min(length/extent,Math.max(.005,1-at/extent)));
        if(role==='visual'){
          const image=kind(item)==='img';
          const thumbnail=pack('tl-cover');
          TimelineMedia.frame(thumbnail,item,mediaURL(item),image);
          b.append(thumbnail,el('b','tl-number',String(index+1).padStart(2,'0')));
          for(const key of item.keyframes||[]){
            const mark=el('i','tl-key-mark');
            mark.style.left='clamp(6px,'+key.at+'%,calc(100% - 6px))';
            b.append(mark);
          }
        }
        if(role==='sound'){
          const wave=pack('tl-wave');
          TimelineMedia.wave(wave,item,mediaURL(item));b.append(wave);
        }
        const title=el('span','tl-clip-name',text);
        if(role==='visual'||role==='sound'){
          const status=[clock(item.seconds)];
          if(item.speed!==1)status.push(item.speed+'×');
          if(item.muted)status.push('Muted');
          else if(role==='sound')status.push(item.role,item.volume+'%');
          else if(item.look!=='none')status.push(looks[item.look]);
          title.append(el('small','',status.join(' · ')));
        }
        b.append(title);
        for(const side of ['left','right']){
          const grip=el('b','tl-handle');grip.dataset.side=side;
          grip.title='Trim '+(side==='left'?'start':'end');b.append(grip);
        }
        dragClip(b,item,lane,role,role==='visual'?spans[index].at:at,item.seconds,spans,extent);
        lane.append(b);
        if(role==='visual'&&index){
          const seam=action('Edit transition · '+transitions[transitionOf(item)],'transition',()=>{
            focusClip(item);
            const menu=get('incoming');
            if(menu){inspectAt(menu.closest('.two'));menu.focus({preventScroll:true})}
          },null,true);
          seam.classList.add('tl-cut');seam.style.left=percent(at/extent);
          seam.setAttribute('aria-pressed',String(transitionOf(item)!=='cut'));
          lane.append(seam);
        }
      }
      if(!entries.length)lane.append(el('span','tl-placeholder',
        {visual:'Drop video or photos',sound:'Add an audio layer',captions:'Add a title or subtitles'}[role]));
      lane.ondragover=e=>{e.preventDefault();e.stopPropagation()};
      lane.ondrop=e=>{e.preventDefault();e.stopPropagation();imports([...e.dataTransfer.files])};
      axis.append(lane);keys.append(label);
    }
    const rows=[[]];
    for(const item of [...project.captions].sort((a,b)=>a.at-b.at)){
      let track=rows.find(r=>!r.length||r.at(-1).at+r.at(-1).length<=item.at+.001);
      if(!track){track=[];rows.push(track)}
      track.push({item,at:item.at,length:item.seconds});
    }
    for(const entries of rows)row('type','Text',entries,'captions');
    row('film','Video',spans.map((s,i)=>({
      item:s.item,at:s.at+s.overlap/2,length:s.length-(s.overlap+(spans[i+1]?.overlap||0))/2
    })),'visual');
    for(const item of sound())row('music','Audio',[{item,at:item.at,length:item.seconds}],'sound');
    if(!sound().length)row('music','Audio',[],'sound');
    axis.onpointerdown=e=>{
      if(e.button!==0||e.target.closest('button'))return;
      stop();axis.setPointerCapture(e.pointerId);
      const rect=axis.getBoundingClientRect();
      axis.onpointermove=ev=>seek((ev.clientX-rect.left)/rect.width*extent);
      axis.onlostpointercapture=()=>{axis.onpointermove=null;followSelection()};
      axis.onpointermove(e);
    };
    tracks.append(timeline);
    tracks.onscroll=updateWindow;
    tracks.onwheel=e=>{
      if(!e.ctrlKey&&!e.metaKey)return;
      e.preventDefault();
      const rect=axis.getBoundingClientRect(),x=bound((e.clientX-rect.left)/rect.width,0,1);
      const offset=e.clientX-rect.left-tracks.scrollLeft;
      changeZoom(zoom+(e.deltaY<0?.5:-.5));
      tracks.scrollLeft=axis.clientWidth*x-offset;
      updateWindow();
    };
    return tracks;
  }
  // The overview is in project coordinates. It stays visible when the lanes
  // are scrolled and shares the same fractional cut positions as the ruler.
  function overview(){
    const {spans,extent}=layout(),map=pack('tl-map'),windowBox=identify(el('b'),'window');
    const track=spans.length?spans:[...sound(),...project.captions].map(item=>({item,at:item.at,length:item.seconds}));
    for(const [index,{at,length,item,overlap}] of track.entries()){
      const region=el('i');
      const x=at+(overlap||0)/2,y=at+length-(spans[index+1]?.overlap||0)/2;
      region.style.left=percent(x/extent);region.style.width=percent((y-x)/extent);
      region.classList.toggle('here',selected===item);map.append(region);
    }
    const control=identify(el('input'),'overview');
    Object.assign(control,{type:'range',min:0,max:extent,step:.001,value:position});
    control.setAttribute('aria-label','Navigate the whole timeline');
    control.oninput=()=>{
      stop();seek(+control.value);
      const tracks=get('tracks'),axis=tracks.querySelector('.tl-axis');
      tracks.scrollLeft=position/extent*axis.clientWidth-(tracks.clientWidth-axis.offsetLeft)/2;
      updateWindow();
    };
    control.onchange=followSelection;
    map.append(windowBox,identify(el('b'),'locator'),control);
    return pack('tl-overview',el('span','','Overview'),map);
  }
  function updateWindow(){
    const tracks=get('tracks'),box=get('window');
    if(!tracks||!box)return;
    const axis=tracks.querySelector('.tl-axis');
    if(!axis.clientWidth)return;
    box.style.width=percent(Math.min(1,(tracks.clientWidth-axis.offsetLeft)/axis.clientWidth));
    box.style.left=percent(tracks.scrollLeft/axis.clientWidth);
  }
  function followSelection(){
    if(!visuals().includes(selected))return;
    const {spans}=layout();
    const item=[...spans].reverse().find(s=>position>=s.at+s.overlap/2)?.item;
    if(item&&item!==selected){
      selected=item;
      mount();mountToolbar();
      get('tracks').querySelectorAll('.tl-visual .tl-block').forEach((b,i)=>b.setAttribute('aria-pressed',visuals()[i]===selected));
      document.querySelectorAll('.tl-map i').forEach((b,i)=>b.classList.toggle('here',visuals()[i]===selected));
      $('extra').scrollTop=0;
    }
  }
  function skipClip(direction){
    const {spans,extent}=layout();
    const stops=spans.map(s=>s.at+s.overlap/2);
    stop();
    seek(direction>0?stops.find(t=>t>position+.002)??extent:stops.reverse().find(t=>t<position-.002)??0);
    followSelection();fitTracks();
  }
  function mountToolbar(){
    const tools=document.querySelector('#shelfTitle .tl-tools');
    if(!tools||!commonBar)return;
    if(get('resume'))get('resume').hidden=true;
    tools.querySelector('.tl-common')?.remove();
    tools.prepend(commonBar);
    const actions=itemActions;
    if(actions){
      tools.querySelector('.tl-item-actions')?.remove();
      tools.insertBefore(actions,get('snap'));
    }
  }
  function showResult(){
    stop();
    const settings=get('settings');
    if(!settings)return;
    if(get('resume')){
      get('resume').hidden=false;
      if(commonBar)get('resume').after(commonBar);
    }
    if(itemActions)settings.querySelector('.tl-selected')?.append(itemActions);
  }
  function fitTracks(){
    const tracks=get('tracks');
    if(!tracks)return;
    if(zoom>1)tracks.scrollLeft=Math.max(0,get('playhead').offsetLeft-(tracks.clientWidth-tracks.querySelector('.tl-axis').offsetLeft)/2);
    updateWindow();
    const chosen=tracks.querySelector('.tl-block[aria-pressed=true]');
    if(chosen){
      const lane=chosen.parentElement;
      if(lane.offsetTop+lane.offsetHeight>tracks.clientHeight)
        tracks.scrollTop=lane.offsetTop+lane.offsetHeight-tracks.clientHeight;
    }
  }
  function changeZoom(value){
    zoom=bound(value,1,16);
    get('zoom').value=zoom;
    get('zoom').title='Timeline zoom · '+zoom+'×';
    get('zoom-value').textContent=zoom+'×';
    get('tracks').querySelector('.tl-lines').style.minWidth=percent(zoom);
    markTime(get('tracks').querySelector('.tl-ruler'),layout().extent);
    draw();fitTracks();
  }
  function keyboardHelp(){
    dialog('Timeline shortcuts','Space     Play / pause\n←  →     Step a frame\nShift + ←  →     Jump one second\nS     Split here\nDelete     Remove selection\nCtrl / ⌘ + D     Duplicate\nCtrl / ⌘ + Z     Undo\nCtrl / ⌘ + Shift + Z     Redo\n+ / −     Change timeline zoom\n0     Fit timeline\nAlt / Option + drag     Ignore snapping');
  }
  document.addEventListener('keydown',e=>{
    if(!onScreen()||upload||document.querySelector('dialog[open]')||
       e.target.closest('input,select,textarea,[contenteditable=true]'))return;
    const k=e.key.toLowerCase(),mod=e.metaKey||e.ctrlKey;
    if(mod&&k==='z')e.shiftKey?restore(redo,undo):restore(undo,redo);
    else if(mod&&k==='d')get('duplicate')?.click();
    else if(mod||e.altKey)return;
    else if(k===' '&&(!e.target.closest('button')||e.target===get('play')))get('play')?.click();
    else if(k==='arrowleft'||k==='arrowright'){
      stop();seek(position+(k==='arrowleft'?-1:1)*(e.shiftKey?1:1/layout().fps));
    }else if(k==='s')split();
    else if(k==='delete'||k==='backspace')get('remove')?.click();
    else if(k==='+'||k==='='||k==='-'||k==='0')changeZoom(k==='0'?1:zoom+(k==='-'?-1:1));
    else return;
    e.preventDefault();
  });
  function intro(){
    releasePreview();
    const {duration,extent}=layout();position=bound(position,0,extent);
    const canvas=identify(el('div','tl-canvas'),'canvas');
    canvas.append(identify(el('canvas'),'pixels'));
    if(duration&&project.logo&&/^[a-f0-9]{32}\.(?:png|jpg|jpeg|webp)$/.test(project.logo.id)){
      const mark=identify(el('img','kitLogo'),'brand-mark'),logo=project.logo;
      mark.src=mediaURL(logo);mark.alt='Brand logo';
      const edges=({tr:'top right',tl:'top left',br:'bottom right',bl:'bottom left'})[logo.corner]||'top right';
      Object.assign(mark.style,{width:bound(Number(logo.width)||14,4,35)+'%',height:'22%',objectFit:'contain',
        objectPosition:edges,inset:'auto',opacity:bound(Number(logo.opacity)||100,5,100)/100});
      for(const edge of edges.split(' '))mark.style[edge]='3.5%';
      canvas.append(mark);
    }
    const ratio={wide:16/9,tall:9/16,square:1}[project.ratio]||16/9;
    canvas.style.setProperty('--tl-ratio',ratio);
    const stage=dropTarget(pack('tl-stage',canvas));
    const noPreview=identify(el('span','tl-fallback','Preview unavailable for this source format.'),'tag-preview');
    noPreview.hidden=true;stage.append(noPreview);
    if(!duration){
      const art=pack('tl-art');
      for(const src of ['abyss','halo','pulse']){
        const img=el('img');img.alt='';img.src='/'+src+'.jpg';art.append(img);
      }
      const empty=pack('tl-empty',art,el('h3','','Start a sequence'),
        action('Add photos or clips','plus',()=>get('import').click()));
      stage.prepend(empty);
    }
    $('screen').replaceChildren(stage);
    const seekbar=identify(el('input'),'seek');
    Object.assign(seekbar,{type:'range',min:0,max:extent,step:.001});
    seekbar.setAttribute('aria-label','Timeline playhead');
    seekbar.oninput=()=>{stop();seek(+seekbar.value);fitTracks()};
    seekbar.onchange=followSelection;
    const playBtn=action('Play','play',play,'play',true);
    playBtn.disabled=!duration&&!sound().length;
    const volume=volumeControl(project,true);
    const visibility=action('Preview captions','cc',()=>{
      showText=!showText;
      canvas.classList.toggle('tl-hide-text',!showText);
      visibility.setAttribute('aria-pressed',String(showText));
      notice(showText?'Captions visible':'Captions hidden in preview only');
    },'show-text',true);
    canvas.classList.toggle('tl-hide-text',!showText);
    visibility.setAttribute('aria-pressed',String(showText));
    visibility.disabled=!project.captions.length;
    const transport=pack('tl-transport',action('Previous cut','begin',()=>skipClip(-1),'prev',true),playBtn,
      action('Next cut','end',()=>skipClip(1),'next',true),
      identify(el('span'),'time'),seekbar,visibility,volume);
    $('caption').replaceChildren(transport);
    $('tag').textContent='Draft preview';$('shelfSwitch').hidden=true;
    $('shelfTitle').textContent='';
    const undoBtn=action('Undo','undo',()=>restore(undo,redo),'undo',true);
    undoBtn.disabled=!undo.length||upload;
    const redoBtn=action('Redo','redo',()=>restore(redo,undo),'redo',true);
    redoBtn.disabled=!redo.length||upload;
    const splitBtn=action('Split','split',split,'split');splitBtn.disabled=!duration&&!selected;
    const snapBtn=action('Snap to edges','magnet',()=>{
      snap=!snap;snapBtn.setAttribute('aria-pressed',String(snap));
      notice(snap?'Snapping on':'Snapping off');
    },'snap',true);
    snapBtn.setAttribute('aria-pressed',String(snap));
    const slider=identify(el('input'),'zoom');
    Object.assign(slider,{type:'range',min:1,max:16,step:.5,value:zoom,title:'Timeline zoom · '+zoom+'×'});
    slider.setAttribute('aria-label','Timeline zoom');slider.oninput=()=>changeZoom(+slider.value);
    const tools=pack('tl-tools',undoBtn,redoBtn,splitBtn,snapBtn,
      action('Keyboard shortcuts','keys',keyboardHelp,'keys',true),
      pack('tl-zoom',identify(el('output','',zoom+'×'),'zoom-value'),
        action('Zoom out','zoomOut',()=>changeZoom(zoom-1),'zoom-out',true),slider,
        action('Zoom in','zoomIn',()=>changeZoom(zoom+1),'zoom-in',true),
        action('Fit timeline','fitTrack',()=>changeZoom(1),'fit-view',true)));
    tools.setAttribute('role','group');tools.setAttribute('aria-label','Timeline actions');
    $('shelfTitle').append(tools);
    mountToolbar();
    $('strip').replaceChildren(makeTracks(),overview());
    trackSize.disconnect();trackSize.observe(get('tracks'));
    draw();
    fitTracks();
  }
  const trackSize=new ResizeObserver(updateWindow);
  function applyDraft(s){
    if(upload)throw Error('Wait for imports to finish before applying edits.');
    stop(); checkpoint(); load(s,true); changed();
  }
  function load(s,keepHistory=false){
    epoch++;upload=false;if(!keepHistory){undo=[];redo=[];showText=true}detailsOpen=false;zoom=1;
    const copy=JSON.parse(JSON.stringify(s||{}));
    const valid=a=>a&&typeof a.id==='string'&&typeof a.name==='string'&&Number.isFinite(a.seconds);
    project={...defaults(),...copy,model:'editor',assets:{
      visuals:Array.isArray(copy.assets?.visuals)?copy.assets.visuals.filter(valid).slice(0,24).map(c=>layerDefaults(c,false)):[],
      sound:Array.isArray(copy.assets?.sound)?copy.assets.sound.filter(valid).slice(0,8).map(c=>layerDefaults(c,true)):[]
    },captions:Array.isArray(copy.captions)?copy.captions.filter(c=>typeof c?.text==='string').slice(0,2000).map(cueStyle):[]};
    delete project.autoCaption;
    selected=visuals()[0]||sound()[0]||project.captions[0]||null;
    position=0;render();
  }
  async function payload(){
    stop();
    const reason=invalid();if(reason)throw Error(reason);
    if(upload)throw Error('Wait for imports to finish.');
    return save();
  }
  return {mount,intro,showResult,controls:check,isImporting:()=>upload,save,load,applyDraft,addJob,addSRT,parseSRT,payload,reset:()=>load(null),leave:stop,
    assistantFonts,previewFont,draftLayout:layout,motionAt,motionPreset,lyricRange,
    referencedMedia:()=>[project,...undo,...redo].flatMap(p=>[...p.assets.visuals,...p.assets.sound].map(c=>c.id))};
})();
