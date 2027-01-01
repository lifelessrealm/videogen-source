'use strict';
// Only the public six-field section records are saved. History and open cards stay local.
window.SongSections=(()=>{
 const paths={
  up:'M12 20V4m-7 7 7-7 7 7',down:'M12 4v16m-7-7 7 7 7-7',
  copy:'M8 9a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v11H8zM15 5V3H4v12h1',
  remove:'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
  undo:'m8 5-5 5 5 5M3 10h12a6 6 0 0 1 6 6v2',redo:'m16 5 5 5-5 5m5-5H9a6 6 0 0 0-6 6v2',
  paste:'M8 5H5a1 1 0 0 0-1 1v15h16V6a1 1 0 0 0-1-1h-3M8 3h8v4H8zM8 11h8m-8 4h6',
  cue:'M4 4h16v13H9l-5 4zm4 5h8m-8 4h5',add:'M12 4v16M4 12h16',
  fold:'m6 9 6 6 6-6',link:'M9 15l6-6M7 11l-2 2a4 4 0 0 0 6 6l2-2m-2-10 2-2a4 4 0 0 1 6 6l-2 2'
 };
 function symbol(key){
  const icon=el('i');icon.setAttribute('aria-hidden','true');
  icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[key]+'"/></svg>';
  return icon
 }
 function create({fields,mode,kinds,voices,delivery,make,parseLyrics,pair,tip,buttonText,inputEvent,lyricsText,transferCues}){
  const box=el('div','msComposer'),list=el('div','msList'),bar=el('div','msSectionFoot'),add=el('div','msQuick'),tools=el('div','msHistory');
  const count=el('span','msPartCount'),state=el('span','msScreen');
  state.setAttribute('role','status');
  list.setAttribute('aria-label','Song sections');list.setAttribute('role','group');
  const choices=Object.fromEntries(kinds.map(k=>[k,k]));
  const history=[],future=[];
  let rows=[],dragged=null,lastEdit=null,views=[],pasteDialog=null;
  function press(text,key,callback,compact=true){
   const n=buttonText(text,callback);n.type='button';n.prepend(symbol(key));
   n.setAttribute('aria-label',text);n.title=text;
   if(compact)n.classList.add('msIcon');
   return n
  }
  const undoButton=press('Undo','undo',undo),redoButton=press('Redo','redo',redo),pasteButton=press('Paste lyrics','paste',paste,false);
  undoButton.title='Undo section edit (Ctrl / ⌘ Z)';redoButton.title='Redo section edit (Ctrl / ⌘ Shift Z)';
  for(const type of ['Verse','Chorus','Bridge']){
   const n=press(type,'add',()=>insert(make(type)),false);n.dataset.part=type;
   n.title='Add '+type.toLowerCase();n.setAttribute('aria-label','Add '+type.toLowerCase());add.append(n)
  }
  const more=el('label','msPartMenu'),picker=el('select');
  picker.setAttribute('aria-label','Add another section');picker.add(new Option('More',''));
  for(const k of kinds)picker.add(new Option(k,k));
  picker.onchange=()=>{if(picker.value)insert(make(picker.value));picker.value=''};
  more.title='Add another section';more.append(symbol('fold'),picker);add.append(more);
  pasteButton.classList.add('msPasteOpen');tools.append(count,pasteButton,undoButton,redoButton);
  bar.append(add,tools);box.append(list,bar,state);
  function sanitized(p){
   const item=make(kinds.includes(p.type)?p.type:'Verse',typeof p.lyrics==='string'?p.lyrics.slice(0,6000):'');
   if(Object.hasOwn(voices,p.vocalStyle))item.vocalStyle=p.vocalStyle;
   if(Object.hasOwn(delivery,p.delivery))item.delivery=p.delivery;
   if([1,2,3,4].includes(p.repeat))item.repeat=p.repeat;
   if(typeof p.direction==='string')item.direction=p.direction.slice(0,64);
   return item
  }
  // Mirrors music_studio.arrangement. An empty chorus follows the nearest
  // preceding written chorus even when either section moves.
  function resolve(){
   let previous=-1,verse=0;
   return rows.map((p,i)=>{
    if(p.type==='Chorus'&&p.lyrics.trim())previous=i;
    const linked=p.type==='Chorus'&&!p.lyrics.trim()&&previous>=0;
    const text=(linked?rows[previous].lyrics:p.lyrics).trim();
    const title=p.type+(p.type==='Verse'?' '+(++verse):'')+(p.repeat>1?' ×'+p.repeat:'');
    return {text,title,linked,previous}
   })
  }
  function plain(){
   return resolve().flatMap(({text},i)=>{
    const p=rows[i],tag='['+p.type+(p.direction.trim()?' - '+p.direction.trim():'')+']';
    return Array.from({length:p.repeat},()=>tag+(text?'\n'+text:''))
   }).join('\n\n')
  }
  function update(){
   undoButton.disabled=!history.length;redoButton.disabled=!future.length;
   for(const n of add.querySelectorAll('button,select'))n.disabled=rows.length>=24;
   count.textContent=rows.length+'/24';count.title=rows.length+' of 24 sections';
   resolve().forEach(({text,title,linked,previous},i)=>{
    const p=rows[i],v=views[i];
    v.card.dataset.kind=p.type;v.title.textContent=title;
    v.lines.textContent=text.split('\n')[0]||'Instrumental';
    v.lines.title=text||'Instrumental';v.inherit.hidden=!linked;
    const noun=p.type.toLowerCase();
    v.words.placeholder=linked?text:'Write '+(/^[aeiou]/.test(noun)?'an ':'a ')+noun+' or leave blank for an instrumental…';
    v.reuse.hidden=!linked;
    if(linked)v.note.textContent='Linked to chorus in section '+(previous+1);
    v.words.setAttribute('aria-description',linked?v.note.textContent+'. Type to write a variation.':'Leave empty for an instrumental part.');
    v.more.classList.toggle('msSet',!!p.direction.trim());
    v.more.title=p.direction.trim()||'Section type and performance cue';
    v.summary.setAttribute('aria-label',title+', section '+(i+1)+' of '+rows.length+'. '+(linked?'Linked chorus. ':'')+v.lines.textContent.slice(0,100));
    v.help.hidden=!(p.vocalStyle==='instrumental'&&text||/[\[\]]/.test(p.direction));
    v.help.textContent=/[\[\]]/.test(p.direction)?'Remove brackets from the cue.':'Choose a singer for these lyrics, or remove the words.'
   });
   box.dispatchEvent(new CustomEvent('songhistory',{bubbles:true,detail:{canUndo:!!history.length,canRedo:!!future.length}}))
  }
  const cloneRows=()=>rows.map(p=>({...p}));
  function snapshot(){
   const focus=document.activeElement;
   return {parts:cloneRows(),simple:fields.lyrics.value,active:views.findIndex(v=>v.card.open),
    details:views.map(v=>!v.options.hidden),field:focus?.dataset?.edit,caret:focus?.selectionStart}
  }
  function checkpoint(field){
   const now=Date.now();
   if(!field||lastEdit?.field!==field||now-lastEdit.time>900){
    history.push(snapshot());if(history.length>60)history.shift()
   }
   future.length=0;lastEdit=field?{field,time:now}:null
  }
  function notify(message=''){
   update();inputEvent(mode);if(message)state.textContent=message
  }
  function restore(from,to,message){
   if(!from.length)return;
   lastEdit=null;to.push(snapshot());
   const saved=from.pop();rows=saved.parts;fields.lyrics.value=saved.simple;draw(saved.active,saved.details);
   const target=views[saved.active];
   if(target){
    const node=saved.field==='lyrics'?target.words:saved.field==='direction'?target.direction:target.summary;
    node.focus();if(saved.caret!=null&&node.setSelectionRange)node.setSelectionRange(saved.caret,saved.caret)
   }else (rows.length?views[0].summary:add.firstChild).focus();
   notify(message)
  }
  function undo(){restore(history,future,'Undid section edit')}
  function redo(){restore(future,history,'Redid section edit')}
  function resetHistory(){history.length=future.length=0;lastEdit=null;update()}
  box.addEventListener('keydown',e=>{
   if(e.isComposing||e.altKey||(!e.ctrlKey&&!e.metaKey))return;
   const key=e.key.toLowerCase();
   if(key!=='z'&&key!=='y')return;
   e.preventDefault();e.stopPropagation();if(key==='y'||e.shiftKey)redo();else undo()
  });
  function insert(part,index=rows.length){
   if(rows.length>=24)return notice('Use up to 24 sections.');
   checkpoint();rows.splice(index,0,sanitized(part));draw(index);
   views[index].words.focus();notify('Added '+part.type+' at position '+(index+1))
  }
  function move(from,to){
   if(to<0||from<0||from===to||to>=rows.length)return;
   checkpoint();
   rows.splice(to,0,rows.splice(from,1)[0]);draw(to);views[to].summary.focus();
   notify('Moved to position '+(to+1))
  }
  function remove(i){
   checkpoint();rows.splice(i,1);
   if(!rows.length)fields.lyrics.value='';
   const next=Math.min(i,rows.length-1);draw(next);
   (views[next]?.summary||add.firstChild).focus();notify('Removed section '+(i+1))
  }
  function paste(){
   if(pasteDialog?.open)return;
   const modal=pasteDialog=el('dialog','msPaste'),text=el('textarea');
   text.maxLength=6000;text.value=lyricsText?lyricsText(rows):fields.lyrics.value;
   text.setAttribute('aria-label','Paste original lyrics');
   text.placeholder='[Verse 1]\n…\n\n[Chorus]\n…\n\n[Verse 2]\n…\n\n[Chorus]';
   const note=tip('Use [Verse] and [Chorus] headings or separate stanzas with blank lines. Leave a chorus empty to follow the previous chorus.');
   const preview=el('p','msPreview');preview.setAttribute('role','status');
   let parts=[];
   function inspect(){
    parts=parseLyrics(text.value);
    preview.textContent=!parts.length?'Paste lyrics to preview sections.':parts.length>24?'Use at most 24 sections.':
     parts.length+' section'+(parts.length===1?'':'s')+' · '+parts.map(x=>x.type+(x.repeat>1?' ×'+x.repeat:'')).join(' / ');
    apply.disabled=!parts.length||parts.length>24||text.value.length>6000
   }
   const apply=button('Replace sections',()=>{
    if(!parts.length||parts.length>24)return;
    checkpoint();rows=(transferCues?transferCues(parts,rows):parts).map(sanitized);fields.lyrics.value=text.value;draw(0);notify('Lyrics arranged');
    modal.close();views[0].words.focus()
   },'small msApply');
   text.oninput=inspect;
   modal.setAttribute('aria-label','Arrange lyrics');
   modal.append(el('h2','','Arrange lyrics'),note,text,preview,pair(button('Cancel',()=>modal.close(),'small'),apply));
   modal.onclose=()=>{modal.remove();if(pasteDialog===modal)pasteDialog=null};
   modal.onkeydown=modal.onpaste=e=>e.stopPropagation();
   document.body.append(modal);inspect();modal.showModal();text.focus();text.select()
  }
  function drag(card,handle,part,i){
   handle.draggable=true;handle.title='Drag to move. On a section heading use Alt + ↑ or ↓.';
   handle.setAttribute('aria-hidden','true');
   handle.ondragstart=e=>{
    dragged=part;e.dataTransfer.setData('text/plain',String(i+1));e.dataTransfer.effectAllowed='move';
    card.classList.add('msDragging')
   };
   const finish=()=>{
    dragged=null;
    for(const row of list.children)row.classList.remove('msOver','msBefore','msDragging')
   };
   handle.ondragend=finish;
   card.ondragover=e=>{
    if(!dragged)return;
    e.preventDefault();e.dataTransfer.dropEffect='move';
    if(dragged!==part){card.classList.add('msOver');card.classList.toggle('msBefore',rows.indexOf(dragged)>i)}
   };
   card.ondragleave=e=>{if(!card.contains(e.relatedTarget))card.classList.remove('msOver','msBefore')};
   card.ondrop=e=>{
    if(!dragged)return;e.preventDefault();e.stopPropagation();
    const from=rows.indexOf(dragged);finish();move(from,i)
   }
  }
  function draw(active=0,expanded=[]){
   list.replaceChildren();views=[];dragged=null;
   if(!rows.length)list.append(el('p','msNothing','Add a section or paste lyrics to start.'));
   rows.forEach((p,i)=>{
    const card=el('details','msSection'),summary=el('summary'),handle=el('span','msGrip');
    handle.append(el('span'));
    const title=el('strong'),lines=el('span','msLines'),inherit=symbol('link'),fold=symbol('fold');
    inherit.className='msInherited';fold.className='msFold';
    drag(card,handle,p,i);
    summary.title='Expand or collapse · Alt + ↑ or ↓ to reorder';
    summary.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown');
    summary.onkeydown=e=>{
     if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
     e.preventDefault();e.stopPropagation();move(i,i+(e.key==='ArrowUp'?-1:1))
    };
    summary.append(handle,title,inherit,lines,fold);
    card.open=i===active;
    card.ontoggle=()=>{
     if(!card.open||!card.isConnected)return;
     for(const v of views)if(v.card!==card)v.card.open=false
    };
    const body=el('div','msBody'),words=el('textarea','msWords'),direction=el('input','msDirection');
    function edit(node,key){
     node.value=p[key];node.dataset.edit=key;
     node.oninput=()=>{if(node.value!==p[key]){checkpoint(node);p[key]=node.value;notify()}};
     node.onblur=()=>{lastEdit=null}
    }
    edit(words,'lyrics');words.setAttribute('aria-label','Section lyrics');words.maxLength=6000;words.rows=2;
    edit(direction,'direction');direction.maxLength=64;direction.placeholder='Performance cue, e.g. hushed harmonies';
    direction.setAttribute('aria-label','Performance cue');
    const reuse=el('div','msReuse'),note=el('span');
    reuse.append(symbol('link'),note,buttonText('Unlink',()=>{
     const from=resolve()[i];if(!from.linked)return;
     checkpoint();p.lyrics=words.value=from.text;words.focus();notify('Chorus is now independent')
    }));
    function choice(key,name,menu){
     const label=el('label','msField'),sel=el('select');
     sel.setAttribute('aria-label',name);
     for(const [val,caption] of Object.entries(menu))sel.add(new Option(caption,val));
     sel.value=String(p[key]);sel.onchange=()=>{
      checkpoint();p[key]=key==='repeat'?+sel.value:sel.value;notify()
     };
     label.append(el('span','',name),sel);return label
    }
    const actions=el('div','msActions');
    const up=press('Move up','up',()=>move(i,i-1)),down=press('Move down','down',()=>move(i,i+1));
    up.disabled=i===0;down.disabled=i===rows.length-1;
    const duplicate=press('Copy','copy',()=>insert(p,i+1));
    duplicate.disabled=rows.length===24;
    actions.append(up,down,duplicate,press('Remove','remove',()=>remove(i)));
    const options=el('div','msOptions');
    options.hidden=!(expanded[i]??!!p.direction);
    const more=press('Section type and cue','cue',()=>{
     options.hidden=!options.hidden;more.setAttribute('aria-expanded',String(!options.hidden));
     if(!options.hidden)direction.focus()
    });
    more.setAttribute('aria-expanded',String(!options.hidden));
    const settings=el('div','msPartSettings');
    settings.append(choice('vocalStyle','Singer',voices),choice('delivery','Delivery',delivery),
     choice('repeat','Repeat',{1:'1×',2:'2×',3:'3×',4:'4×'}),more);
    options.append(choice('type','Section',choices),direction);
    const help=el('p','msWarning');
    body.append(actions,words,reuse,settings,options,help);
    card.append(summary,body);list.append(card);
    views.push({card,summary,title,lines,words,options,direction,more,reuse,note,inherit,help})
   });
   update()
  }
  fields.sections={
   checkValidity:()=>true,
   get value(){return cloneRows()},
   set value(parts){
    if(pasteDialog?.open)pasteDialog.close();
    rows=Array.isArray(parts)?parts.slice(0,24).filter(p=>p&&typeof p==='object').map(sanitized):[];
    history.length=future.length=0;lastEdit=null;draw()
   }
  };
  function start(){
   if(rows.length)return;
   const parts=parseLyrics(fields.lyrics.value);
   rows=parts.length&&parts.length<=24?parts.map(sanitized):[make(),make('Chorus')];draw()
  }
  draw();
  return {box,plain,start,paste,undo,redo,resetHistory,canUndo:()=>!!history.length,canRedo:()=>!!future.length}
 }
 return {create}
})();
