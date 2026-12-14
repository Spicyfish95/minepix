import {rgba,hsv,fromRgba,fromHsv,hsl,fromHsl,normalizeColor} from './colors.js';
import {spectrumColorAt,spectrumCoordsFor,wheelHitAt} from './palette-ops.js';

const PICKER_KEY='pixpix-color-picker-mode-v1';
const CHANNEL_KEY='pixpix-color-channel-mode-v1';
const PICKERS=['sv','wheel','spectrum'];
const CHANNELS=['hsv','rgb','hsl'];
const SPECS={
  h:['H',360,'色相'],s:['S',100,'饱和度'],v:['V',100,'明度'],l:['L',100,'亮度'],
  r:['R',255,'红色'],g:['G',255,'绿色'],b:['B',255,'蓝色'],a:['A',255,'透明度']
};

function readMode(key,allowed,fallback){
  try{const value=localStorage.getItem(key);return allowed.includes(value)?value:fallback;}catch{return fallback;}
}

function drawContrastCursor(ctx,x,y,radius=5){
  ctx.save();
  ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.strokeStyle='#000';ctx.lineWidth=2.5;ctx.stroke();
  ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke();
  ctx.restore();
}

export function initColorAdjustments({onPreview,onCommit,onPickBackgroundPreview,onPickBackgroundCommit,onSelectTarget,onAddWarning}={}){
  const host=document.createElement('section');host.id='color-adjustments';host.setAttribute('aria-label','颜色编辑器');
  const initialPicker=readMode(PICKER_KEY,PICKERS,'sv');
  const initialChannel=readMode(CHANNEL_KEY,CHANNELS,'hsv');
  host.innerHTML=`
    <div class="color-adjust-heading">
      <div class="color-picker-tabs" role="tablist" aria-label="选色器模式">
        <button type="button" role="tab" data-picker="sv" title="SV 色块">色块</button>
        <button type="button" role="tab" data-picker="wheel" title="HSV 色轮">色轮</button>
        <button type="button" role="tab" data-picker="spectrum" title="全光谱色谱">色谱</button>
      </div>
      <select aria-label="颜色通道模式">
        <option value="hsv">HSV</option>
        <option value="rgb">RGB</option>
        <option value="hsl">HSL</option>
      </select>
    </div>
    <div class="color-selector-body">
      <div class="color-picker-stage">
        <div class="color-sv-wrap">
          <div class="color-sv" role="slider" tabindex="0" aria-label="饱和度与明度" aria-valuemin="0" aria-valuemax="100"><span></span></div>
          <div class="color-hue-bar" role="slider" tabindex="0" aria-label="色相" aria-valuemin="0" aria-valuemax="360"><span></span></div>
        </div>
        <canvas class="color-wheel" width="184" height="184" hidden aria-label="HSV 色轮"></canvas>
        <canvas class="color-spectrum" width="212" height="118" hidden aria-label="色谱"></canvas>
      </div>
      <div class="color-adjust-channels"></div>
    </div>
  `;
  const anchor=document.getElementById('add-color')||document.getElementById('palette');
  anchor.after(host);

  const modeSelect=host.querySelector('select');
  modeSelect.value=initialChannel;
  const pickerTabs=[...host.querySelectorAll('[data-picker]')];
  const svWrap=host.querySelector('.color-sv-wrap');
  const square=host.querySelector('.color-sv'),marker=square.firstElementChild;
  const hueBar=host.querySelector('.color-hue-bar'),hueMarker=hueBar.firstElementChild;
  const wheelCanvas=host.querySelector('.color-wheel'),spectrumCanvas=host.querySelector('.color-spectrum');
  const rows=host.querySelector('.color-adjust-channels');

  // Enhance existing .color-current with clickable FG/BG bars and `!` add-to-palette warnings,
  // preserving #color, #background-color, #hex, and #color-role IDs for all existing bindings.
  const colorCurrent=document.querySelector('.color-current');
  if(colorCurrent){
    const fgInput=document.getElementById('color'),bgInput=document.getElementById('background-color');
    const readout=colorCurrent.querySelector('.color-readout'),oldSwatches=colorCurrent.querySelector('.color-swatches');
    if(oldSwatches){oldSwatches.hidden=true;}
    const bars=document.createElement('div');bars.className='color-bars';
    const makeBar=(role,label,input,warningId,title)=>{
      const row=document.createElement('div');row.className=`color-bar-row ${role}-bar`;row.dataset.colorTarget=role;row.title=title;
      const chip=document.createElement('div');chip.className='color-bar-chip';
      const fill=document.createElement('span');fill.className='color-bar-fill';
      const tag=document.createElement('span');tag.className='color-bar-tag';tag.textContent=label;
      chip.append(fill,tag);
      if(input){chip.append(input);input.classList.add('color-bar-native');}
      const warn=document.createElement('button');warn.type='button';warn.id=warningId;warn.className='color-warning-btn';warn.textContent='!';
      warn.hidden=true;warn.title='此颜色不在色板中，点击添加到色板';warn.setAttribute('aria-label',warn.title);
      warn.onclick=e=>{e.stopPropagation();onAddWarning?.(role);};
      row.onclick=()=>onSelectTarget?.(role);
      row.ondblclick=e=>{if(e.target!==warn)input?.click();};
      row.append(chip,warn);
      return{row,fill,warn};
    };
    const fgBar=makeBar('fg','FG',fgInput,'fg-warning','前景色 · 点击设为当前调整目标（双击调用系统取色）');
    const bgBar=makeBar('bg','BG',bgInput,'bg-warning','背景色 · 点击设为当前调整目标（双击调用系统取色）');
    const swapBtn=document.createElement('button');swapBtn.type='button';swapBtn.dataset.action='swap-colors';swapBtn.className='visual-button color-swap-btn';swapBtn.title='交换前背景色 (X)';swapBtn.setAttribute('aria-label','交换前背景色');
    const pair=document.createElement('div');pair.className='color-bar-stack';pair.append(fgBar.row,bgBar.row);
    const topLine=document.createElement('div');topLine.className='color-bars-top';topLine.append(pair,swapBtn);
    bars.append(topLine);
    if(readout)bars.append(readout);
    colorCurrent.prepend(bars);
  }

  let pickerMode=initialPicker;
  let current='#edb75b';
  let channels={h:38,s:62,v:93,a:255};
  let hslState={h:38,s:80,l:64,a:255};
  let rgb={r:237,g:183,b:91,a:255};
  let wheelZone=null,wheelHueCache=null;

  function syncFromHex(value){
    const next=normalizeColor(value);
    if(next===current)return;
    current=next;
    rgb=rgba(next);
    const nextHsv=hsv(next),nextHsl=hsl(next);
    channels={...nextHsv,h:nextHsv.s&&nextHsv.v?nextHsv.h:channels.h,a:rgb.a};
    hslState={...nextHsl,h:nextHsl.s&&nextHsl.l>0&&nextHsl.l<100?nextHsl.h:channels.h,a:rgb.a};
  }

  function ensureWheelRing(size,innerRatio){
    if(wheelHueCache&&wheelHueCache.width===size)return wheelHueCache;
    const c=host.ownerDocument.createElement('canvas');c.width=size;c.height=size;
    const ctx=c.getContext('2d'),cx=size/2,cy=size/2,outerR=size/2-4,innerR=outerR*innerRatio;
    for(let deg=0;deg<360;deg++){
      const a0=(deg-0.6)*Math.PI/180,a1=(deg+0.6)*Math.PI/180;
      ctx.beginPath();ctx.arc(cx,cy,outerR,a0,a1);ctx.arc(cx,cy,innerR,a1,a0,true);ctx.closePath();
      ctx.fillStyle=`hsl(${deg},100%,50%)`;ctx.fill();
    }
    ctx.beginPath();ctx.arc(cx,cy,outerR,0,Math.PI*2);ctx.strokeStyle='rgba(128,128,128,0.45)';ctx.lineWidth=1;ctx.stroke();
    ctx.beginPath();ctx.arc(cx,cy,innerR,0,Math.PI*2);ctx.stroke();
    wheelHueCache=c;
    return c;
  }

  function paintWheel(){
    const ctx=wheelCanvas.getContext('2d'),size=wheelCanvas.width,cx=size/2,cy=size/2,outerR=size/2-4,innerRatio=0.76,innerR=outerR*innerRatio,half=innerR*Math.SQRT1_2*0.92;
    ctx.clearRect(0,0,size,size);
    ctx.drawImage(ensureWheelRing(size,innerRatio),0,0);
    const left=cx-half,top=cy-half,side=half*2;
    ctx.fillStyle=fromHsv({h:channels.h,s:100,v:100});ctx.fillRect(left,top,side,side);
    const whiteGrad=ctx.createLinearGradient(left,0,left+side,0);whiteGrad.addColorStop(0,'#fff');whiteGrad.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=whiteGrad;ctx.fillRect(left,top,side,side);
    const blackGrad=ctx.createLinearGradient(0,top,0,top+side);blackGrad.addColorStop(0,'rgba(0,0,0,0)');blackGrad.addColorStop(1,'#000');
    ctx.fillStyle=blackGrad;ctx.fillRect(left,top,side,side);
    ctx.strokeStyle='rgba(128,128,128,0.45)';ctx.lineWidth=1;ctx.strokeRect(left,top,side,side);
    const rad=channels.h*Math.PI/180,midR=(outerR+innerR)/2;
    drawContrastCursor(ctx,cx+Math.cos(rad)*midR,cy+Math.sin(rad)*midR,4.5);
    drawContrastCursor(ctx,left+channels.s/100*side,top+(1-channels.v/100)*side,4.5);
  }

  function paintSpectrum(){
    const ctx=spectrumCanvas.getContext('2d'),w=spectrumCanvas.width,h=spectrumCanvas.height;
    ctx.clearRect(0,0,w,h);
    const hueGrad=ctx.createLinearGradient(0,0,w,0);
    hueGrad.addColorStop(0,'#f00');hueGrad.addColorStop(1/6,'#ff0');hueGrad.addColorStop(2/6,'#0f0');
    hueGrad.addColorStop(0.5,'#0ff');hueGrad.addColorStop(4/6,'#00f');hueGrad.addColorStop(5/6,'#f0f');hueGrad.addColorStop(1,'#f00');
    ctx.fillStyle=hueGrad;ctx.fillRect(0,0,w,h);
    const topGrad=ctx.createLinearGradient(0,0,0,h/2);topGrad.addColorStop(0,'#fff');topGrad.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=topGrad;ctx.fillRect(0,0,w,h/2);
    const botGrad=ctx.createLinearGradient(0,h/2,0,h);botGrad.addColorStop(0,'rgba(0,0,0,0)');botGrad.addColorStop(1,'#000');
    ctx.fillStyle=botGrad;ctx.fillRect(0,h/2,w,h/2);
    const {nx,ny}=spectrumCoordsFor(current);
    drawContrastCursor(ctx,nx*w,ny*h,4.5);
  }

  function paint(){
    svWrap.hidden=pickerMode!=='sv';
    wheelCanvas.hidden=pickerMode!=='wheel';
    spectrumCanvas.hidden=pickerMode!=='spectrum';
    for(const tab of pickerTabs)tab.setAttribute('aria-selected',String(tab.dataset.picker===pickerMode));

    square.style.setProperty('--hue',fromHsv({h:channels.h,s:100,v:100}));
    marker.style.left=channels.s+'%';marker.style.top=(100-channels.v)+'%';
    square.setAttribute('aria-valuenow',channels.s);square.setAttribute('aria-valuetext',`饱和度 ${channels.s}%，明度 ${channels.v}%`);
    hueMarker.style.top=(channels.h/360*100)+'%';hueBar.setAttribute('aria-valuenow',channels.h);

    if(pickerMode==='wheel')paintWheel();
    else if(pickerMode==='spectrum')paintSpectrum();

    const m=modeSelect.value;
    for(const row of rows.children){
      const key=row.dataset.channel,[,max]=SPECS[key];
      const value=key==='a'?rgb.a:m==='rgb'?rgb[key]:m==='hsl'?hslState[key]:channels[key];
      for(const input of row.querySelectorAll('input'))input.value=value;
      let gradient;
      if(key==='h')gradient='linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)';
      else if(key==='l')gradient=`linear-gradient(to right,${fromHsl({...hslState,l:0,a:255})},${fromHsl({...hslState,l:50,a:255})},${fromHsl({...hslState,l:100,a:255})})`;
      else{
        const colorAt=n=>key==='a'?fromRgba({...rgb,a:n}):m==='rgb'?fromRgba({...rgb,[key]:n,a:255}):m==='hsl'?fromHsl({...hslState,[key]:n,a:255}):fromHsv({...channels,[key]:n,a:255});
        gradient=`linear-gradient(to right,${colorAt(0)},${colorAt(max)})`;
      }
      row.querySelector('[type=range]').style.background=gradient;
    }
  }

  function updateBars({fg,bg,activeTarget,fgWarning,bgWarning}={}){
    if(!colorCurrent)return;
    const fgRow=colorCurrent.querySelector('.fg-bar'),bgRow=colorCurrent.querySelector('.bg-bar');
    if(fg&&fgRow){fgRow.querySelector('.color-bar-fill').style.background=fg;}
    if(bg&&bgRow){bgRow.querySelector('.color-bar-fill').style.background=bg;}
    if(activeTarget&&fgRow&&bgRow){
      fgRow.classList.toggle('active',activeTarget==='fg');
      bgRow.classList.toggle('active',activeTarget==='bg');
    }
    const fw=colorCurrent.querySelector('#fg-warning'),bw=colorCurrent.querySelector('#bg-warning');
    if(fw&&fgWarning!==undefined)fw.hidden=!fgWarning;
    if(bw&&bgWarning!==undefined)bw.hidden=!bgWarning;
  }

  function update(value,extra){
    syncFromHex(value);
    updateBars(extra);
    paint();
  }

  function emit(colorValue,button=0,commit=false){
    const bg=button===2;
    if(bg&&onPickBackgroundPreview){
      onPickBackgroundPreview(colorValue);
      if(commit)onPickBackgroundCommit?.(colorValue);
    }else{
      onPreview?.(colorValue);
      if(commit)onCommit?.(colorValue);
    }
  }

  function apply(key,value,commit=false){
    const [,max]=SPECS[key],m=modeSelect.value;
    value=Math.round(Math.max(0,Math.min(max,value)));
    if(key==='a'){
      rgb.a=value;channels.a=value;hslState.a=value;current=fromRgba(rgb);
    }else if(m==='rgb'&&['r','g','b'].includes(key)){
      rgb[key]=value;current=fromRgba(rgb);
      const nextHsv=hsv(current),nextHsl=hsl(current);
      channels={...nextHsv,h:nextHsv.s&&nextHsv.v?nextHsv.h:channels.h,a:rgb.a};
      hslState={...nextHsl,h:nextHsl.s&&nextHsl.l>0&&nextHsl.l<100?nextHsl.h:hslState.h,a:rgb.a};
    }else if(m==='hsl'){
      hslState[key]=value;current=fromHsl(hslState);rgb=rgba(current);
      const nextHsv=hsv(current);
      channels={...nextHsv,h:key==='h'?value:(nextHsv.s&&nextHsv.v?nextHsv.h:hslState.h),a:rgb.a};
    }else{
      channels[key]=value;current=fromHsv(channels);rgb=rgba(current);
      const nextHsl=hsl(current);
      hslState={...nextHsl,h:key==='h'?value:(nextHsl.s&&nextHsl.l>0&&nextHsl.l<100?nextHsl.h:channels.h),a:rgb.a};
    }
    paint();
    emit(current,0,commit);
  }

  function build(){
    rows.replaceChildren();
    const list=modeSelect.value==='rgb'?['r','g','b','a']:modeSelect.value==='hsl'?['h','s','l','a']:['h','s','v','a'];
    for(const key of list){
      const [text,max,label]=SPECS[key],row=document.createElement('label');row.dataset.channel=key;
      row.innerHTML=`<span>${text}</span><input type="range" min="0" max="${max}" aria-label="${label}"><input type="number" min="0" max="${max}" aria-label="${label}数值">`;
      for(const input of row.querySelectorAll('input')){
        input.oninput=()=>{if(input.value!==''&&input.validity.valid)apply(key,+input.value);};
        input.onchange=()=>{if(input.value!==''&&input.validity.valid)apply(key,+input.value,true);};
      }
      rows.append(row);
    }
    paint();
  }

  function setPickerMode(next){
    if(!PICKERS.includes(next))return;
    pickerMode=next;
    try{localStorage.setItem(PICKER_KEY,next);}catch{}
    paint();
  }
  function setChannelMode(next){
    if(!CHANNELS.includes(next))return;
    modeSelect.value=next;
    try{localStorage.setItem(CHANNEL_KEY,next);}catch{}
    build();
  }

  for(const tab of pickerTabs)tab.onclick=()=>setPickerMode(tab.dataset.picker);
  modeSelect.onchange=()=>{try{localStorage.setItem(CHANNEL_KEY,modeSelect.value);}catch{}build();};

  function bindSurface(node,compute){
    let dragButton=null;
    node.oncontextmenu=e=>e.preventDefault();
    node.onpointerdown=e=>{
      if(e.button!==0&&e.button!==2)return;
      e.preventDefault();dragButton=e.button;node.focus?.({preventScroll:true});
      try{node.setPointerCapture(e.pointerId);}catch{}
      const colorVal=compute(e,true);if(colorVal)emit(colorVal,dragButton,false);
    };
    node.onpointermove=e=>{
      if(dragButton===null||!node.hasPointerCapture(e.pointerId))return;
      const colorVal=compute(e,false);if(colorVal)emit(colorVal,dragButton,false);
    };
    const finish=e=>{
      if(dragButton===null)return;
      const button=dragButton;dragButton=null;
      const colorVal=compute(e,false);
      if(node.hasPointerCapture(e.pointerId))try{node.releasePointerCapture(e.pointerId);}catch{}
      emit(colorVal||current,button,true);
    };
    node.onpointerup=finish;
    node.onpointercancel=e=>{
      if(dragButton===null)return;
      const button=dragButton;dragButton=null;
      if(node.hasPointerCapture(e.pointerId))try{node.releasePointerCapture(e.pointerId);}catch{}
      emit(current,button,true);
    };
  }

  bindSurface(square,event=>{
    const r=square.getBoundingClientRect();if(!r.width||!r.height)return null;
    channels.s=Math.round(Math.max(0,Math.min(1,(event.clientX-r.left)/r.width))*100);
    channels.v=Math.round((1-Math.max(0,Math.min(1,(event.clientY-r.top)/r.height)))*100);
    syncFromHex(fromHsv(channels));paint();return current;
  });
  square.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const step=event.shiftKey?10:1;apply(event.key==='ArrowLeft'||event.key==='ArrowRight'?'s':'v',channels[event.key==='ArrowLeft'||event.key==='ArrowRight'?'s':'v']+(['ArrowRight','ArrowUp'].includes(event.key)?step:-step),true);};

  bindSurface(hueBar,event=>{
    const r=hueBar.getBoundingClientRect();if(!r.height)return null;
    channels.h=Math.round(Math.max(0,Math.min(1,(event.clientY-r.top)/r.height))*360);
    const next=fromHsv(channels);current=next;rgb=rgba(next);hslState={...hsl(next),h:channels.h,a:rgb.a};
    paint();return current;
  });
  hueBar.onkeydown=event=>{if(!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const step=event.shiftKey?15:3;apply('h',(channels.h+(event.key==='ArrowDown'?step:-step)+360)%360,true);};

  bindSurface(wheelCanvas,(event,isStart)=>{
    const r=wheelCanvas.getBoundingClientRect();if(!r.width||!r.height)return null;
    const scale=wheelCanvas.width/r.width,cx=wheelCanvas.width/2,cy=wheelCanvas.height/2,outerR=wheelCanvas.width/2-4,innerR=outerR*0.76,half=innerR*Math.SQRT1_2*0.92;
    const dx=(event.clientX-r.left)*scale-cx,dy=(event.clientY-r.top)*scale-cy;
    if(isStart){
      const hit=wheelHitAt(dx,dy,outerR,0.76,0.92);
      wheelZone=hit?hit.zone:null;
    }
    if(wheelZone==='ring'){
      channels.h=Math.round((Math.atan2(dy,dx)*180/Math.PI+360)%360)%360;
      const next=fromHsv(channels);current=next;rgb=rgba(next);hslState={...hsl(next),h:channels.h,a:rgb.a};
      paint();return current;
    }
    if(wheelZone==='square'){
      channels.s=Math.round(Math.max(0,Math.min(1,(dx+half)/(2*half)))*100);
      channels.v=Math.round(Math.max(0,Math.min(1,(half-dy)/(2*half)))*100);
      syncFromHex(fromHsv(channels));paint();return current;
    }
    return null;
  });

  bindSurface(spectrumCanvas,event=>{
    const r=spectrumCanvas.getBoundingClientRect();if(!r.width||!r.height)return null;
    const nx=Math.max(0,Math.min(1,(event.clientX-r.left)/r.width));
    const ny=Math.max(0,Math.min(1,(event.clientY-r.top)/r.height));
    const next=spectrumColorAt(nx,ny,rgb.a);
    channels={...hsv(next),h:Math.round(nx*360),a:rgb.a};
    current=next;rgb=rgba(next);hslState={...hsl(next),h:channels.h,a:rgb.a};
    paint();return current;
  });

  build();
  return{update,setPickerMode,setChannelMode};
}
