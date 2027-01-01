'use strict';
window.VideoTuning = (()=>{
 const fields={},wan=[],linked=[];
 let profiles,modelKey;
 const defaults=key=>({camera:'auto',lens:'auto',sampler:key==='wan'?'uni_pc':'res_multistep',
  scheduler:'simple',tile:'balanced',shift:8,cfg:5,continuity:'bridge',seedMode:'increment'});
 function mount(){
  const block=$('advanced'), anchor=$('negRow');
  function add(cls,text=''){
   const box=el('div',cls,text);block.insertBefore(box,anchor);return box
  }
  profiles=el('div','tuneProfiles');
  block.insertBefore(profiles,block.querySelector('.two'));
  for(const [name,steps,cfg,shift] of [['Preview',12,4,6],['Balanced',20,5,8],['Detail',36,5.5,8]]){
   const btn=button(name,()=>{const options=read();load({...options,...{sampler:defaults(model()).sampler,scheduler:'simple',cfg,shift}});
    $('steps').value=steps;draftChanged();sync()},'tunePreset');
   btn.title=steps+' steps · default sampler and schedule'+(name==='Detail'?' · longer generation':'');
   btn.dataset.steps=steps;btn.dataset.cfg=cfg;btn.dataset.shift=shift;profiles.append(btn)
  }
  function field(row,key,title,values){
   const container=el('div'),label=el('label','',title);
   const input=fields[key]=el(values instanceof Array?'input':'select');
   input.id=label.htmlFor='tune-'+key;container.append(label);row.append(container);
   if(input.tagName==='SELECT'){
    const wrap=el('div','select'),arrow=el('i');arrow.innerHTML=icon('down');
    for(const [v,text] of Object.entries(values))input.add(new Option(text,v));
    wrap.append(input,arrow);container.append(wrap)
   } else {input.type='number';[input.min,input.max,input.step]=values;input.required=true;container.append(input)}
   return input
  }
  const pair=add('two');
  field(pair,'sampler','Sampler',{uni_pc:'UniPC',uni_pc_bh2:'UniPC BH2',res_multistep:'RES multistep',euler:'Euler',heun:'Heun',dpmpp_2m:'DPM++ 2M'});
  field(pair,'scheduler','Noise schedule',{simple:'Simple',normal:'Normal',sgm_uniform:'SGM uniform',beta:'Beta'});
  let w=add('two');wan.push(w);
  field(w,'cfg','Guidance (CFG)',[1,14,.1]);field(w,'shift','Noise shift',[1,16,.1]);
  wan.push(add('tuneHint','Higher guidance follows the prompt more closely. Shift changes how much time the sampler spends at high noise. Start at 5 and 8.'));
  w=add('tuneDecode');wan.push(w);
  field(w,'tile','Decoder tile size',{small:'256 px · Lower memory',balanced:'384 px · Balanced',large:'640 px · More memory'});
  const c=add('two');
  field(c,'camera','Camera',{auto:'As written',locked:'Locked',push:'Push in',pull:'Pull back',panleft:'Pan left',panright:'Pan right',rise:'Rise',orbit:'Orbit',track:'Tracking',aerial:'Aerial',handheld:'Handheld'});
  field(c,'lens','Lens',{auto:'As written',wide:'18 mm · Wide',normal:'35 mm · Natural',portrait:'85 mm · Portrait',macro:'100 mm · Macro'});
  add('tuneHint','Camera and lens add directions to the prompt. The model interprets the movement.');
  const l=add('two');linked.push(l);
  field(l,'continuity','Shot start',{bridge:'Previous frame',first:'Original image',cut:'Fresh shot'});
  field(l,'seedMode','Shot seeds',{increment:'Increment',locked:'Keep fixed'});
  block.addEventListener('input',sync)
 }
 function read(){
  return Object.fromEntries(Object.entries(fields).filter(([k])=>model()==='wan'||!['cfg','shift','tile'].includes(k)).map(([k,i])=>[k,i.type==='number'?Number(i.value):i.value]))
 }
 function load(s={}){
  if(!profiles)mount();
  modelKey=model();
  const h=modelKey==='h3';wan.forEach(x=>x.hidden=h);
  for(const item of fields.sampler.options)item.hidden=item.disabled=h&&item.value.startsWith('uni_pc');
  for(const [k,v] of Object.entries(defaults(modelKey))){
   const i=fields[k];i.value=s[k]??v;
   if(!i.value||i.selectedOptions?.[0]?.disabled)i.value=v
  }
  sync()
 }
 function sync(){
  if(!profiles)return;
  linked.forEach(x=>x.hidden=!linkedVideo());
  const s=read();ShotStudio.sync();
  for(const b of profiles.children)b.setAttribute('aria-pressed',String(+$('steps').value===+b.dataset.steps&&s.sampler===defaults(modelKey).sampler&&s.scheduler==='simple'&&(modelKey==='h3'||(s.cfg===+b.dataset.cfg&&s.shift===+b.dataset.shift))))
 }
 function valid(){
  if(model()==='wan')for(const input of [fields.cfg,fields.shift])if(!input.checkValidity()){
   ShotStudio.fineTune(input);input.reportValidity();return false
  }
  return true
 }
 return {read,load,sync,valid};
})();
