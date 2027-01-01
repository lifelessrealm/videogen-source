'use strict';
// Transcription is a normal local job. Closing the dialog leaves the SRT in Library.
window.TimelineSpeech = (() => {
 const languages={auto:'Detect automatically',en:'English',zh:'Chinese',de:'German',es:'Spanish',fr:'French',it:'Italian',ja:'Japanese',ko:'Korean',pt:'Portuguese',ru:'Russian',ar:'Arabic',hi:'Hindi',nl:'Dutch'};
 function open({project,onCues,karaoke=false}){
  const d=el('dialog');d.id='speech';d.setAttribute('aria-labelledby','speechTitle');
  d.innerHTML='<div class="row"><h2 id="speechTitle">Auto captions</h2><button class="round" aria-label="Close">'+icon('x')+'</button></div><p>Whisper listens on this device. Timing follows your trims, transitions and speed changes.</p>';
  document.body.append(d);
  const form=el('div','speechFields'), grid=el('div','two'), bar=el('progress'), message=el('p'), actions=el('div','row');
  let timer, job, busy=false, cues;
  d.querySelector('button').onclick=()=>d.close();
  d.onclose=()=>{clearInterval(timer);d.remove();if(busy)notice('Check the queue for progress. Find the finished SRT in Library.')};
  function field(parent,name,label,options){
   const box=el('div'),title=el('label','',label),wrap=el('div','select'),input=el('select');
   title.htmlFor=input.id='speech-'+name;
   for(const [value,text] of Object.entries(options))input.add(new Option(text,value));
   wrap.append(input);wrap.insertAdjacentHTML('beforeend',icon('down').replace('<svg','<svg class="speechArrow"'));
   box.append(title,wrap);parent.append(box);return input
  }
  const source=field(form,'source','Listen to',{dialogue:'Clip audio + dialogue tracks',mix:'Full mix with music and effects',clips:'Clip audio only',sound:'Added audio only'});
  form.append(grid);
  const model=field(grid,'model','Local model',{whisper_base:'Whisper Base',whisper_tiny:'Whisper Tiny'});
  const language=field(grid,'language','Spoken language',languages);
  const translation=field(grid,'translation','Output',{original:'Original language',english:'Translate to English'});
  const words=field(grid,'words','Caption length',{0:'Full phrases',1:'Individual words',3:'3 words',6:'6 words',10:'10 words'});
  const run=button('Create captions',start,'primary'), close=button('Close',()=>d.close(),'small');
  const cancel=button('Cancel job',async()=>{try{await api('cancel',{id:job});cancel.disabled=true}catch(e){message.textContent=e.message}},'small');
  if(!state.available.whisper_base&&state.available.whisper_tiny)model.value='whisper_tiny';
  words.value='6';bar.max=100;bar.hidden=true;message.setAttribute('role','status');
  if(karaoke){
   d.querySelector('h2').textContent='Listen for lyric timings';
   d.querySelector('p').textContent='Whisper estimates word starts on this device. For best results, use an isolated vocal track. Check lyrics and timing before you export.';
   source.value=project.assets.sound.length?'sound':'mix';
   words.value='1';words.disabled=translation.disabled=true
  }
  translation.onchange=()=>{words.disabled=translation.value==='english';if(words.disabled)words.value='0'};
  function update(){
   const ready=!!state.available[model.value];
   run.textContent=ready?'Create captions':'Choose models';
   message.textContent=ready?'The SRT will also be saved in Library. Existing captions stay in place.':'Install '+model.selectedOptions[0].text+' in Model settings to get started.';
   actions.replaceChildren(close,run)
  }
  model.onchange=update;d.append(form,bar,message,actions);update();d.showModal();
  function failed(error){
   clearInterval(timer);busy=false;form.hidden=false;run.disabled=false;cancel.disabled=false;bar.hidden=true;
   update();message.textContent=error.message
  }
  async function start(){
   if(cues){try{onCues(cues);d.close()}catch(e){message.textContent=e.message}return}
   if(!state.available[model.value]){d.close();StudioModels.open();return}
   busy=true;run.disabled=true;message.textContent='Queuing local transcription…';
   try{
    const config={source:source.value,transcriber:model.value,language:language.value,translation:translation.value,words:+words.value};
    job=(await api('render',{...project,autoCaption:config,captions:[],project:window.projectId||''})).id;
    if(!d.open)return;
    form.hidden=true;bar.hidden=false;bar.value=0;close.textContent='Run in background';actions.replaceChildren(close,cancel);
    await refresh();
    if(!d.open)return;
    timer=setInterval(tick,440);tick()
   }catch(e){failed(e)}
  }
  async function tick(){
   const j=state.jobs.find(v=>v.id===job);
   if(!j)return;
   bar.value=j.progress;message.textContent=state.paused&&j.status==='queued'?'Queue paused. Close this panel and resume in Queue.':j.message;
   if(live(j))return;
   clearInterval(timer);busy=false;
   try{
    if(j.status!=='done')throw Error(j.message||'Transcription stopped.');
    const r=await fetch('/media/'+job);if(!r.ok)throw Error('Open Library to view the SRT.');
    cues=StudioEditor.parseSRT(await r.text());
    if(!d.open)return;
    bar.hidden=true;const preview=el('div','speechPreview');
    for(const cue of cues){const row=el('div');row.append(el('time','',Math.floor(cue.at/60)+':'+String(Math.floor(cue.at%60)).padStart(2,'0')),el('span','',cue.text));preview.append(row)}
    d.insertBefore(preview,message);message.textContent='Review the text and timing. You can edit each caption after adding it.';
    close.textContent='Keep in Library';run.textContent=karaoke?'Use word timings':'Add '+cues.length+(cues.length===1?' caption':' captions');run.disabled=false;actions.replaceChildren(close,run)
   }catch(e){failed(e)}
  }
 }
 return {open};
})();
