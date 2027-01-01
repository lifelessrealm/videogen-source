'use strict';
window.TimelineAudio=(()=>{
  const round=n=>Math.round(n*1000)/1000;
  const isImage=clip=>fileTypes.image.split(',').includes('.'+clip.name.split('.').pop().toLowerCase());
  const cadenceOptions=[1,2,4,8,16];
  const duckOptions=[['off','Off'],['gentle','Gentle'],['balanced','Balanced'],['deep','Deep']];
  function check(draft){
    const {visuals,sound}=draft.assets;
    if(!visuals.length)return;
    const {duration}=StudioEditor.draftLayout(draft);
    if(duration>1800)throw Error('This edit exceeds 30 minutes.');
    if([...sound,...draft.captions].some(c=>c.at>=duration))
      throw Error('This edit would leave a track past the end. Move it earlier or keep more of the video.');
  }
  function sync(draft,layout,music,bpm,beats,offset){
    const {visuals,sound}=draft.assets,track=sound[music];
    const step=beats*60/bpm,origin=(track.at??0)+offset;
    let last=0;
    for(let i=0;i<visuals.length-1;i++){
      const end=Math.round((origin+step*(i+1))*layout.fps)/layout.fps;
      const length=round(end-last),clip=visuals[i];
      if(end>(track.at??0)+track.seconds+.001)throw Error('The song ends before the last cut. Choose fewer beats per cut.');
      if(length<.1||length>1800)throw Error('Use a longer interval or a different tempo.');
      if(!isImage(clip)&&length>clip.seconds+.001)
        throw Error('Clip '+(i+1)+' needs '+length+'s. Choose fewer beats per cut or extend the clip.');
      clip.seconds=length;
      visuals[i+1].transition='cut';
      last=end;
    }
    track.role='music';
    const cuts=visuals.length-1;
    return cuts+(cuts===1?' cut after ':' cuts every ')+beats+(beats===1?' beat':' beats')+' · '+bpm+' BPM';
  }
  function trim(draft,layout,lane,index,cuts,pose){
    const list=draft.assets[lane],clip=list[index],video=lane==='visuals',span=video?layout.spans[index]:null;
    const speed=clip.speed||1,length=clip.seconds,capacity=(video?24:8)-list.length;
    const frame=t=>video?round(Math.round(t*layout.fps)/layout.fps):round(t);
    // Keep both overlapping ends intact so the adjacent transitions keep their timing.
    const lead=span?.overlap||0,tail=video?layout.spans[index+1]?.overlap||0:0;
    const candidates=cuts.map(([a,b])=>[Math.max(lead*2,frame(a)),Math.min(length-tail*2,b>=length-.001?length:frame(b))])
      .filter(([a,b])=>b-a>=.099&&(!a||a>=.1)&&(b===length||length-b>=.1))
      .sort((a,b)=>(b[1]-b[0])-(a[1]-a[0]));
    const gaps=[];
    for(const [a,b] of candidates){
      if(gaps.some(([left,right])=>a<right+.1&&b>left-.1))continue;
      if(a&&b!==length&&gaps.filter(([x,y])=>x&&y!==length).length>=capacity)continue;
      gaps.push([a,b]);
    }
    if(!gaps.length)throw Error(cuts.length?'No cuts fit here. Free up track space or shorten adjacent transitions.':'No pauses matched. Try a higher threshold or a shorter minimum pause.');
    gaps.sort((a,b)=>a[0]-b[0]);
    const parts=[];
    let start=0,kept=0;
    for(const [a,b] of [...gaps,[length,length]]){
      if(a>start){
        const part={...clip,trim:round((clip.trim||0)+start*speed),seconds:round(a-start)};
        if(parts.length){part.fadeIn=0;if(video)part.transition='cut'}
        if(a<length)part.fadeOut=0;
        if(!video)part.at=round((clip.at??0)+kept);
        if(video&&clip.keyframes?.length){
          const lo=start/length*100,hi=a/length*100;
          const positions=[lo,...clip.keyframes.map(k=>k.at).filter(t=>t>lo&&t<hi),hi];
          if(positions.length>12)throw Error('Simplify the motion keyframes before trimming.');
          part.keyframes=positions.map(t=>({...pose(clip,t),at:round(100*(t-lo)/(hi-lo))}))
            .filter((k,i,all)=>!i||all[i-1].at!==k.at);
        }
        parts.push(part);kept+=part.seconds;
      }
      start=b;
    }
    if(!parts.length)throw Error('The edit would remove this entire clip.');
    list.splice(index,1,...parts);
    if(video){
      const ripple=t=>round(t-gaps.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(t-span.at,b)-a),0));
      draft.captions=draft.captions.map(c=>{
        const at=ripple(c.at);return {...c,at,seconds:round(ripple(c.at+c.seconds)-at)};
      }).filter(c=>c.seconds>=.05);
    }
    return gaps.length+' of '+cuts.length+(cuts.length===1?' pause':' pauses')+' · '+round(length-kept)+'s shorter · '+parts.length+(parts.length===1?' clip':' clips');
  }
  function value(n,min,max,label){
    if(!Number.isFinite(n)||n<min||n>max)throw Error(label+' must be between '+min+' and '+max+'.');
    return n;
  }
  function analysisSource({id,trim=0,speed=1,seconds}){
    if(!/^(?:job\.[a-f0-9]{24}|[a-f0-9]{32}\.[a-z0-9]{2,4})$/.test(id))throw Error('Choose a saved audio or video clip first.');
    return {id,trim:value(trim,0,86400,'Start'),speed:value(speed,.25,4,'Speed'),seconds:value(seconds,.1,1800,'Duration')};
  }
  function motion(clip,action){
    const {preset,easing=clip.easing??'smooth',keyframes,zoom}=action;
    if(!['smooth','linear'].includes(easing))throw Error('Choose smooth or linear easing.');
    let name;
    if(keyframes!==undefined){
      if(preset!==undefined||zoom!==undefined)throw Error('Choose either a preset or custom keyframes.');
      if(!Array.isArray(keyframes)||!keyframes.length||keyframes.length>12)throw Error('Specify 1 to 12 motion keyframes.');
      let last=-1;
      clip.keyframes=keyframes.map(k=>{
        const at=value(k?.at,0,100,'Keyframe position');
        if(at<=last)throw Error('Use distinct keyframe times in increasing order.');
        last=at;
        return {at,zoom:value(k.zoom,100,400,'Zoom'),x:value(k.x,0,100,'Pan X'),y:value(k.y,0,100,'Pan Y')};
      });
      name=keyframes.length+(keyframes.length===1?' keyframe':' keyframes');
    }else{
      if(zoom!==undefined)value(zoom,100,400,'Zoom');
      const path=StudioEditor.motionPreset(preset,zoom);
      name=path.name;
      clip.keyframes=path.keyframes;
    }
    clip.easing=easing;
    const range=clip.keyframes.map(k=>k.zoom);
    return 'Clip '+action.index+' · '+name+(range.length?' · '+Math.max(...range)+'% max · '+easing:'');
  }
  // Both the dialog and the assistant use the same edit on a detached draft.
  // Analysis may resolve after a different edit, so commit only on an exact match.
  async function edit(draft,action){
    const before=JSON.stringify(draft),next=JSON.parse(before);
    const {type,index,level='balanced'}=action;
    if(!Number.isInteger(index)||index<1)throw Error('Choose a clip number starting at 1.');
    const lane=type==='motion'?'visuals':type==='trim_silence'?action.track:'sound';
    if(!['sound','visuals'].includes(lane))throw Error('Choose a video or audio track.');
    const clip=next.assets[lane][index-1];
    if(!clip&&!(type==='smart_audio'&&level==='off'))
      throw Error('Add '+(lane==='sound'?'audio':'visual')+' clip '+index+' to the timeline first.');
    let summary;
    if(type==='beat_sync'){
      if(next.assets.visuals.length<2)throw Error('Beat sync needs at least two visual clips. Add another shot to create a cut.');
      const {beats=4,bpm}=action;
      if(!cadenceOptions.includes(beats))throw Error('Choose 1, 2, 4, 8 or 16 beats per cut.');
      const timing=bpm===undefined?await api('audio-tools',{action:'beat',...analysisSource(clip)}):{bpm,offset:0};
      value(timing.bpm,15,760,'Tempo');
      value(timing.offset,0,clip.seconds,'Beat offset');
      summary=sync(next,StudioEditor.draftLayout(next),index-1,timing.bpm,beats,timing.offset);
    }else if(type==='smart_audio'){
      const option=duckOptions.find(([key])=>key===level);
      if(!option)throw Error('Choose a smart audio level.');
      next.duckLevel=level;
      if(level==='off')summary='Keep the music at its normal level.';
      else{
        clip.role='music';
        const count=next.assets.sound.filter(s=>s.role==='music').length;
        summary=option[1]+' · '+count+(count===1?' music layer':' music layers')+' will follow the dialogue level.';
      }
    }else if(type==='trim_silence'){
      if(lane==='visuals'&&isImage(clip))throw Error('Choose a video with sound or an audio layer.');
      const {threshold=-38,pause=.6,padding=.1}=action;
      value(threshold,-65,-15,'Silence threshold');value(pause,.2,5,'Pause');value(padding,0,.5,'Padding');
      const {cuts}=await api('audio-tools',{action:'silence',...analysisSource(clip),threshold,pause,padding});
      if(!Array.isArray(cuts)||!cuts.every(c=>Array.isArray(c)&&c.length===2&&c.every(Number.isFinite)&&c[0]>=0&&c[0]<c[1]&&c[1]<=clip.seconds+.001))
        throw Error('Could not read the pause timings. Analyze the clip again.');
      summary=trim(next,StudioEditor.draftLayout(next),lane,index-1,cuts,StudioEditor.motionAt);
    }else if(type==='motion')summary=motion(clip,action);
    else throw Error('Unknown timeline tool.');
    check(next);
    if(JSON.stringify(draft)!==before)throw Error('The timeline changed during analysis. Review this edit again.');
    draft.assets=next.assets;
    draft.captions=next.captions;
    if(type==='smart_audio')draft.duckLevel=next.duckLevel;
    return summary;
  }
  function open(original,visualIndex,soundIndex,apply){
    const modal=el('dialog','tl-audio-lab'),head=el('div','lab-head'),tabs=el('div','lab-tabs'),
      body=el('div','lab-body'),footer=el('div','lab-actions'),result=el('div','lab-result');
    const {visuals,sound}=original.assets;
    const layers=sound.map((s,i)=>[String(i),(i+1)+' · '+s.name]);
    const selectedMusic=sound[soundIndex]?.role==='music'?soundIndex:Math.max(0,sound.findIndex(s=>s.role==='music'));
    let serial=0,review=null;
    const cancel=button('Cancel',()=>modal.close(),'small'),commit=button('Apply edit',()=>{
      if(!review)return;
      try{apply(review);modal.close();notice('Timeline updated. Undo restores your previous edit.')}
      catch(err){result.textContent=err.message}
    },'primary');
    const analyze=button('Review',null,'outline');
    result.setAttribute('role','status');
    modal.setAttribute('aria-label','Timeline audio tools');
    modal.onkeydown=e=>e.stopPropagation();
    modal.onclose=()=>{serial++;modal.remove()};
    head.append(el('h2','','Timeline audio'),button('Close',()=>modal.close(),'small'));
    footer.append(cancel,analyze,commit);
    modal.append(head,tabs,body,result,footer);
    function reset(){
      serial++;review=null;commit.disabled=true;analyze.disabled=false;
      result.textContent='Review the change before applying. You can undo it in one step.';
      result.classList.remove('ready');
    }
    function field(label,input){
      const row=el('label','lab-field');row.append(el('span','',label),input);body.append(row);
      input.addEventListener('input',reset);input.addEventListener('change',reset);return input;
    }
    function select(label,choices,value){
      const s=el('select');
      for(const [key,name] of choices)s.append(new Option(name,key));
      s.value=String(value);if(s.selectedIndex<0)s.selectedIndex=0;
      return field(label,s);
    }
    function number(label,value,min,max,step){
      const n=el('input');Object.assign(n,{type:'number',value,min,max,step,required:true});
      return field(label,n);
    }
    function panel(tab){
      reset();body.replaceChildren();
      [...tabs.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(i===tab)));
      const note=t=>body.append(el('p','lab-note',t));
      const unavailable=t=>{result.textContent=t;analyze.disabled=true};
      let build;
      analyze.textContent='Review';
      if(tab===0){
        note('Snap the start of each shot to a regular beat. This sets hard cuts and marks your song as music. The final shot keeps its length. Captions and audio stay in place.');
        if(!layers.length||visuals.length<2)return unavailable('Add music and at least two visual clips to use Beat sync.');
        const song=select('Music track',layers,selectedMusic);
        const cadence=select('Cut every',cadenceOptions.map(n=>[n,n===1?'1 beat':n+' beats']),4);
        const tempo=number('Tempo · BPM','',15,760,'any');tempo.required=false;tempo.placeholder='Detect automatically';
        analyze.textContent='Find beats';
        tempo.oninput=()=>analyze.textContent=tempo.value?'Review':'Find beats';
        build=draft=>edit(draft,{type:'beat_sync',index:Number(song.value)+1,beats:+cadence.value,
          bpm:tempo.value?Number(tempo.value):undefined});
      }else if(tab===1){
        note('Lower music automatically while the video or a dialogue layer is audible. Set other background tracks to Music and sound effects to Effects in the inspector.');
        if(!layers.length&&original.duckLevel==='off')return unavailable('Add a music layer to balance your mix.');
        const song=select('Music track',layers,selectedMusic);
        const strength=select('Duck music',duckOptions,original.duckLevel==='off'?'balanced':original.duckLevel);
        build=draft=>edit(draft,{type:'smart_audio',index:Number(song.value)+1,level:strength.value});
      }else{
        note('Remove the longest pauses that fit on the timeline. Trimming video also shifts captions. Separate audio stays in place. Trimming an audio layer affects only that layer.');
        const clips=[...visuals.map((s,i)=>['visuals.'+i,'Video '+(i+1)+' · '+s.name])
          .filter((_,i)=>!isImage(visuals[i])),
          ...sound.map((s,i)=>['sound.'+i,'Audio '+(i+1)+' · '+s.name])];
        if(!clips.length)return unavailable('Choose a video with sound or add an audio layer.');
        const source=select('Source clip',clips,soundIndex>=0?'sound.'+soundIndex:'visuals.'+visualIndex);
        const threshold=number('Quiet below · dB',-38,-65,-15,1);
        const pause=number('Pause length · s',.6,.2,5,.05);
        const padding=number('Keep each side · s',.1,0,.5,.01);
        analyze.textContent='Find pauses';
        build=draft=>{
          const [track,index]=source.value.split('.');
          return edit(draft,{type:'trim_silence',track,index:Number(index)+1,threshold:+threshold.value,pause:+pause.value,padding:+padding.value});
        };
      }
      analyze.onclick=async()=>{
        for(const n of body.querySelectorAll('input'))if(!n.reportValidity())return;
        reset();const id=serial,draft=JSON.parse(JSON.stringify(original));
        analyze.disabled=true;result.textContent='Checking this edit on your device…';
        try{
          const summary=await build(draft);
          if(serial!==id)return;
          result.textContent=summary;result.classList.add('ready');review=draft;commit.disabled=false;
        }catch(e){if(serial===id)result.textContent=e.message}
        finally{if(serial===id)analyze.disabled=false}
      };
    }
    ['Beat sync','Smart audio','Trim silence'].forEach((name,i)=>tabs.append(button(name,()=>panel(i),'small')));
    document.body.append(modal);panel(0);modal.showModal();
  }
  return {open,edit};
})();
