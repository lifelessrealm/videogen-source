/* Standalone viewer for the app's indexed, uncompressed triangle meshes. */
(() => {
  'use strict';
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const types = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  function unpack(bytes) {
    const d = new DataView(bytes), uint = i => d.getUint32(i, true);
    if (uint(0) !== 0x46546c67 || uint(4) !== 2 || uint(8) !== bytes.byteLength ||
        uint(16) !== 0x4e4f534a || uint(12) > 2097152) throw Error('Invalid GLB header.');
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, uint(12))));
    const base = 28 + uint(12);
    if (uint(base - 4) !== 0x004e4942 || uint(base - 8) + base !== bytes.byteLength)
      throw Error('Missing GLB data.');
    function array(id, kind) {
      const a = doc.accessors[id], b = doc.bufferViews[a.bufferView], T = types[a.componentType];
      const count = components[a.type], offset = (b.byteOffset || 0) + (a.byteOffset || 0);
      if (!T || a.type !== kind || !Number.isSafeInteger(offset) || offset < 0 ||
          b.buffer !== 0 || b.byteStride || !Number.isSafeInteger(a.count) ||
          a.count < 1 || a.count > 12000000 || a.count*count*T.BYTES_PER_ELEMENT > b.byteLength)
        throw Error('Unsupported mesh data.');
      return new T(bytes, base + offset, a.count*count);
    }
    const part = doc.meshes[0].primitives[0], at = part.attributes;
    const p = new Float32Array(array(at.POSITION, 'VEC3'));
    const idx = new Uint32Array(array(part.indices, 'SCALAR'));
    if (idx.length % 3 || idx.some(i => i >= p.length/3)) throw Error('Invalid triangle indices.');
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i=0; i<p.length; ++i) {
      const a = i%3; lo[a] = Math.min(lo[a],p[i]); hi[a] = Math.max(hi[a],p[i]);
    }
    const size = Math.max(...hi.map((x,k)=>x-lo[k]));
    if (!Number.isFinite(size) || size <= 0) throw Error('The mesh is empty.');
    const mid = hi.map((x,k)=>(x+lo[k])*0.5);
    for (let i=0; i<p.length; ++i) p[i] = (p[i]-mid[i%3])*1.55/size;
    const n = at.NORMAL === undefined ? new Float32Array(p.length) : array(at.NORMAL,'VEC3');
    if (at.NORMAL === undefined) {
      for (let i=0; i<idx.length; i+=3) {
        const a=idx[i]*3, b=idx[i+1]*3, c=idx[i+2]*3;
        const ux=p[b]-p[a], uy=p[b+1]-p[a+1], uz=p[b+2]-p[a+2];
        const vx=p[c]-p[a], vy=p[c+1]-p[a+1], vz=p[c+2]-p[a+2];
        const x=uy*vz-uz*vy, y=uz*vx-ux*vz, z=ux*vy-uy*vx;
        for(let j=i; j<i+3; ++j) {
          const k=idx[j]*3; n[k]+=x; n[k+1]+=y; n[k+2]+=z;
        }
      }
    }
    const colors = at.COLOR_0 === undefined ? null : array(at.COLOR_0,'VEC3');
    if (n.length !== p.length || (colors && colors.length !== p.length)) throw Error('Unmatched mesh attributes.');
    const material=doc.materials?.[part.material]?.pbrMetallicRoughness;
    const finish=[material?.metallicFactor??0,material?.roughnessFactor??.82];
    const studio=doc.asset.generator==='Video Gen • Silhouette';
    let texture=null,uv=null,weights=null,animation=null,pivots=[0,0];
    if(studio&&at.TEXCOORD_0!==undefined&&material?.baseColorTexture){
      const image=doc.images[doc.textures[material.baseColorTexture.index].source];
      const view=doc.bufferViews[image.bufferView];
      if(image.uri||image.mimeType!=='image/png'||view.buffer!==0||view.byteLength>48*1024*1024)
        throw Error('Only embedded PNG textures are supported.');
      texture=new Blob([new Uint8Array(bytes,base+(view.byteOffset||0),view.byteLength)],{type:'image/png'});
      uv=array(at.TEXCOORD_0,'VEC2');
      if(uv.length!==p.length/3*2)throw Error('Invalid texture coordinates.');
    }
    if(studio&&at.WEIGHTS_0!==undefined&&doc.skins?.[0]?.joints?.length===3){
      weights=array(at.WEIGHTS_0,'VEC4');
      if(weights.length!==p.length/3*4)throw Error('Invalid skin weights.');
      const first=doc.nodes[2].translation[1],second=first+doc.nodes[3].translation[1];
      pivots=[first,second].map(y=>(y-mid[1])*1.55/size);
    }
    const clip=doc.animations?.[0];
    if(studio&&clip&&['Turntable','Sway'].includes(clip.name)){
      const tracks=clip.channels.map(channel=>{
        const sampler=clip.samplers[channel.sampler];
        const times=array(sampler.input,'SCALAR'),rot=array(sampler.output,'VEC4');
        if(times.length<2||times.length>5000||times.length*4!==rot.length||times.at(-1)<=0)
          throw Error('Invalid motion data.');
        const axis=clip.name==='Turntable'?1:2;
        // One rotation axis per curve. Interpolate normalized glTF keyframes.
        return time=>{
          let i=1;
          while(i<times.length-1&&times[i]<time)i++;
          const fraction=(time-times[i-1])/(times[i]-times[i-1]);
          const component=c=>rot[(i-1)*4+c]*(1-fraction)+rot[i*4+c]*fraction;
          return 2*Math.atan2(component(axis),component(3));
        };
      });
      animation={name:clip.name,tracks,seconds:array(clip.samplers[0].input,'SCALAR').at(-1)};
    }
    return {p,n,idx,colors,uv,texture,finish,weights,pivots,animation};
  }

  const vertex = `#version 300 es
    layout(location=0) in vec3 point;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec3 color;
    layout(location=3) in vec2 uv;
    layout(location=4) in vec4 weights;
    uniform vec2 orbit, scale, tilt, pivots;
    out vec3 viewNormal;
    out vec3 albedo;
    out vec2 texcoord;
    mat2 rotateZ(float angle) {
      float s=sin(angle),c=cos(angle);
      return mat2(c,s,-s,c);
    }
    vec2 hinged(vec2 position, float pivot, mat2 rotation) {
      vec2 center=vec2(0.,pivot);
      return rotation*(position-center)+center;
    }
    void main() {
      vec2 s=sin(orbit), c=cos(orbit);
      mat3 r=mat3(1,0,0, 0,c.y,s.y, 0,-s.y,c.y) * mat3(c.x,0,-s.x, 0,1,0, s.x,0,c.x);
      vec3 pos=point, dir=normal;
      if(weights.y+weights.z>0.) {
        mat2 spine=rotateZ(tilt.x), crown=rotateZ(tilt.y);
        vec2 middle=hinged(point.xy,pivots.x,spine);
        vec2 upper=hinged(hinged(point.xy,pivots.y,crown),pivots.x,spine);
        pos.xy=weights.x*point.xy+weights.y*middle+weights.z*upper;
        dir.xy=weights.x*normal.xy+weights.y*spine*normal.xy+weights.z*spine*crown*normal.xy;
      }
      vec3 q=r*pos;
      viewNormal=r*normalize(dir);
      albedo=color;
      texcoord=uv;
      gl_Position=vec4(q.xy*scale,-0.36*q.z,1.0-0.13*q.z);
    }`;
  const fragment = `#version 300 es
    precision highp float;
    in vec3 viewNormal;
    in vec3 albedo;
    in vec2 texcoord;
    uniform sampler2D surface;
    uniform vec2 finish;
    out vec4 outputColor;
    void main() {
      vec3 v=normalize(viewNormal);
      if (v.z<0.) v=-v;
      float diffuse=max(0.,dot(v,normalize(vec3(-.45,.75,.8))));
      float rim=pow(1.-max(0.,v.z),3.);
      vec3 base=albedo*texture(surface,texcoord).rgb;
      float metal=finish.x,gloss=1.-finish.y;
      float spec=pow(max(0.,dot(v,normalize(vec3(-.35,.42,.9)))),12.+84.*gloss);
      vec3 light=mix(vec3(.06+.65*gloss*gloss),base*1.85,metal);
      vec3 environment=mix(vec3(.20,.16,.13),base*.82,metal);
      vec3 lit=base*(.33+.80*diffuse)*(1.-.42*metal)+light*spec+environment*rim;
      outputColor=vec4(pow(max(vec3(0.),lit),vec3(.454545)),1.);
    }`;

  window.videoGenMesh = function videoGenMesh(container, url) {
    const controller = new AbortController(), options = { signal:controller.signal };
    const shell=document.createElement('div'), canvas=document.createElement('canvas');
    const info=document.createElement('span'), reset=document.createElement('button'), play=document.createElement('button');
    shell.style.cssText='position:absolute;inset:0;display:grid;place-items:center;isolation:isolate;background:radial-gradient(ellipse at 50% 40%,#35353c,#1a1a1f 70%,#141416);overflow:hidden';
    canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;cursor:grab;touch-action:none';
    canvas.tabIndex=0;
    canvas.setAttribute('aria-label','3D preview. Drag or use the arrow keys to rotate. Scroll to zoom.');
    info.style.cssText='position:absolute;left:12px;bottom:10px;max-width:calc(100% - 115px);font-size:12px;color:#dddde3;pointer-events:none;background:#141416c9;padding:5px 9px;border-radius:7px';
    info.textContent='Loading 3D preview…';
    reset.type='button'; reset.textContent='Reset view'; reset.hidden=true;
    reset.style.cssText='position:absolute;right:12px;bottom:10px;font-size:12px;color:#ffaf80;padding:5px 9px;border-radius:7px;background:#141416c9;border:1px solid #ffffff29';
    play.type='button';play.hidden=true;
    play.style.cssText=reset.style.cssText+';bottom:auto;top:12px;padding:7px 12px;border-radius:20px';
    shell.append(canvas,info,reset,play);
    const oldPosition=container.style.position;
    if (getComputedStyle(container).position==='static') container.style.position='relative';
    container.replaceChildren(shell);
    let gl, observer, frame;
    async function load() {
      const uri=new URL(url,location.href);
      if (uri.origin!==location.origin) throw Error('Only local models are supported.');
      const response=await fetch(uri,options);
      if (!response.ok) throw Error('Unable to load the mesh.');
      const {p,n,idx,colors,uv,texture,finish,weights,pivots,animation}=unpack(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      gl=canvas.getContext('webgl2',{antialias:true,alpha:true});
      if (!gl) throw Error('Enable WebGL 2 to preview this file, or open it in Blender.');
      const program=gl.createProgram();
      for(const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
        const shader=gl.createShader(type);
        gl.shaderSource(shader,src);gl.compileShader(shader);
        if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error('Unable to initialize lighting.');
        gl.attachShader(program,shader);gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('Unable to prepare the 3D preview.');
      gl.useProgram(program);gl.enable(gl.DEPTH_TEST);
      for (const [i,data] of [p,n,colors,uv,weights].entries()) {
        if(!data){
          if(i===2)gl.vertexAttrib3f(i,...(texture?[1,1,1]:[.70,.64,.58]));
          else if(i===4)gl.vertexAttrib4f(i,1,0,0,0);
          continue;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
        gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,[3,3,3,2,4][i],gl.FLOAT,false,0,0);
      }
      gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
      if(texture){
        const image=new Image(),source=URL.createObjectURL(texture);
        try{
          image.src=source;await image.decode();
          if(controller.signal.aborted)return;
          gl.texImage2D(gl.TEXTURE_2D,0,gl.SRGB8_ALPHA8,gl.RGBA,gl.UNSIGNED_BYTE,image);
        }finally{URL.revokeObjectURL(source)}
      }else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.uniform2f(gl.getUniformLocation(program,'finish'),...finish);
      gl.uniform2f(gl.getUniformLocation(program,'pivots'),...pivots);
      const tilt=gl.getUniformLocation(program,'tilt');
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,idx,gl.STATIC_DRAW);
      const orbit=gl.getUniformLocation(program,'orbit'), scale=gl.getUniformLocation(program,'scale');
      let yaw=-.32, pitch=.12, zoom=1, drag=null, playing=false, position=0, last=0;
      function draw() {
        if (controller.signal.aborted) return;
        const dpi=Math.min(2,devicePixelRatio||1);
        const w=Math.max(1,Math.round(canvas.clientWidth*dpi)), h=Math.max(1,Math.round(canvas.clientHeight*dpi));
        if (canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
        gl.viewport(0,0,w,h);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
        pitch=Math.min(1.55,Math.max(-1.55,pitch));zoom=Math.min(5,Math.max(.3,zoom));
        const angles=animation?.tracks.map(track=>track(position))||[];
        const sway=animation?.name==='Sway';
        gl.uniform2f(tilt,sway?angles[0]:0,sway?angles[1]:0);
        gl.uniform2f(orbit,yaw+(sway?0:angles[0]||0),pitch);
        gl.uniform2f(scale,zoom*Math.min(1,h/w),zoom*Math.min(1,w/h));
        gl.drawElements(gl.TRIANGLES,idx.length,gl.UNSIGNED_INT,0);
      }
      observer=new ResizeObserver(draw);observer.observe(shell);
      canvas.addEventListener('pointerdown',e=>{
        canvas.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY]; canvas.style.cursor='grabbing';
      },options);
      canvas.addEventListener('pointermove',e=>{
        if(!drag)return;
        yaw+=(e.clientX-drag[0])*.012; pitch+=(e.clientY-drag[1])*.012;
        drag=[e.clientX,e.clientY];draw();
      },options);
      canvas.addEventListener('lostpointercapture',()=>{drag=null;canvas.style.cursor='grab';},options);
      canvas.addEventListener('wheel',e=>{
        e.preventDefault();zoom*=Math.exp(-e.deltaY*.001);draw();
      },{...options,passive:false});
      canvas.addEventListener('keydown',e=>{
        if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','+','-','='].includes(e.key))return;
        e.preventDefault();
        yaw+=(Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft'))*.16;
        pitch+=(Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp'))*.16;
        if (e.key==='+'||e.key==='=')zoom*=1.2;
        if (e.key==='-')zoom/=1.2;
        draw();
      },options);
      function tick(now){
        if(controller.signal.aborted||!playing)return;
        if(shell.clientWidth&&shell.clientHeight){
          position=(position+Math.min(.12,(now-last)/1000))%animation.seconds;
          draw();
        }
        last=now;frame=requestAnimationFrame(tick);
      }
      function toggle(next){
        playing=next;cancelAnimationFrame(frame);
        play.textContent=(next?'Pause ':'Play ')+animation.name.toLowerCase();
        play.setAttribute('aria-pressed',String(next));
        if(playing){last=performance.now();frame=requestAnimationFrame(tick)}
      }
      if(animation){
        play.hidden=false;play.addEventListener('click',()=>toggle(!playing),options);
        toggle(!matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
      reset.addEventListener('click',()=>{yaw=-.32;pitch=.12;zoom=1;position=0;draw();},options);
      info.textContent=[(idx.length/3).toLocaleString()+' triangles',texture?'Texture':'',weights?'3 joints':'','Drag to orbit','Scroll to zoom'].filter(Boolean).join(' · ');
      reset.hidden=false;draw();
    }
    load().catch(e=>{
      if (!controller.signal.aborted) info.textContent='Preview unavailable. '+e.message;
    });
    return () => {
      controller.abort();observer?.disconnect();cancelAnimationFrame(frame);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      if (shell.parentNode===container) {shell.remove();container.style.position=oldPosition;}
    };
  };
})();
