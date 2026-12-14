import {normalizeColor,rgba,fromRgba,hsv,fromHsv,colorLuma} from './colors.js';

function resolvedIndices(length,selectedIndices){
  const list=[...new Set(selectedIndices)].filter(i=>Number.isInteger(i)&&i>=0&&i<length).sort((a,b)=>a-b);
  return list.length>1?list:Array.from({length},(_,i)=>i);
}

function channelValue(hex,channel){
  if(channel==='hue')return hsv(hex).h;
  if(channel==='saturation')return hsv(hex).s;
  if(channel==='value')return hsv(hex).v;
  if(channel==='luma')return colorLuma(hex);
  const c=rgba(hex);
  if(channel==='red')return c.r;
  if(channel==='green')return c.g;
  if(channel==='blue')return c.b;
  if(channel==='alpha')return c.a;
  return 0;
}

export function sortPaletteEntries(palette,selectedIndices,channel,ascending=true){
  const targets=resolvedIndices(palette.length,selectedIndices);
  if(targets.length<2){
    return{colors:palette.slice(),origins:palette.map((_,i)=>i),changed:false};
  }
  const keyed=targets.map(index=>{
    const color=palette[index],cHsv=hsv(color),cRgb=rgba(color);
    return{index,color,primary:channelValue(color,channel),h:cHsv.h,s:cHsv.s,v:cHsv.v,a:cRgb.a};
  });
  const dir=ascending?1:-1;
  keyed.sort((a,b)=>{
    if(a.primary!==b.primary)return (a.primary-b.primary)*dir;
    if(a.h!==b.h)return (a.h-b.h)*dir;
    if(a.s!==b.s)return (a.s-b.s)*dir;
    if(a.v!==b.v)return (a.v-b.v)*dir;
    if(a.a!==b.a)return (a.a-b.a)*dir;
    return a.index-b.index;
  });
  const colors=palette.slice(),origins=palette.map((_,i)=>i);
  targets.forEach((slot,pos)=>{
    colors[slot]=keyed[pos].color;
    origins[slot]=keyed[pos].index;
  });
  const changed=origins.some((origin,i)=>origin!==i);
  return{colors,origins,changed};
}

export function reversePaletteEntries(palette,selectedIndices){
  const targets=resolvedIndices(palette.length,selectedIndices);
  if(targets.length<2){
    return{colors:palette.slice(),origins:palette.map((_,i)=>i),changed:false};
  }
  const colors=palette.slice(),origins=palette.map((_,i)=>i);
  const count=targets.length;
  for(let i=0;i<count;i++){
    const to=targets[i],from=targets[count-1-i];
    colors[to]=palette[from];
    origins[to]=from;
  }
  const changed=origins.some((origin,i)=>origin!==i);
  return{colors,origins,changed};
}

export function gradientPaletteEntries(palette,selectedIndices,type='linear'){
  const sorted=[...new Set(selectedIndices)].filter(i=>Number.isInteger(i)&&i>=0&&i<palette.length).sort((a,b)=>a-b);
  const origins=palette.map((_,i)=>i);
  if(sorted.length<3||sorted[sorted.length-1]-sorted[0]+1!==sorted.length){
    return{colors:palette.slice(),origins,changed:false,error:'请选择至少 3 个连续色块以生成渐变'};
  }
  const start=sorted[0],end=sorted[sorted.length-1],span=end-start;
  const colors=palette.slice(),c1=rgba(palette[start]),c2=rgba(palette[end]);
  const h1=hsv(palette[start]),h2=hsv(palette[end]);
  let hueStart=h1.h,hueEnd=h2.h;
  if(h1.s===0||h1.v===0)hueStart=hueEnd;
  else if(h2.s===0||h2.v===0)hueEnd=hueStart;
  const dh=((hueEnd-hueStart+540)%360)-180;
  for(let i=start+1;i<end;i++){
    const t=(i-start)/span;
    if(type==='hue'){
      colors[i]=fromHsv({
        h:(hueStart+dh*t+360)%360,
        s:h1.s+(h2.s-h1.s)*t,
        v:h1.v+(h2.v-h1.v)*t,
        a:c1.a+(c2.a-c1.a)*t
      });
    }else{
      colors[i]=fromRgba({
        r:c1.r+(c2.r-c1.r)*t,
        g:c1.g+(c2.g-c1.g)*t,
        b:c1.b+(c2.b-c1.b)*t,
        a:c1.a+(c2.a-c1.a)*t
      });
    }
  }
  const changed=colors.some((c,i)=>c!==palette[i]);
  return{colors,origins,changed};
}

export function dropPaletteEntries(palette,selectedSet,targetSlot,{copy=false}={}){
  const selected=[...selectedSet].filter(i=>Number.isInteger(i)&&i>=0&&i<palette.length).sort((a,b)=>a-b);
  const originsDefault=palette.map((_,i)=>i);
  if(!selected.length){
    return{colors:palette.slice(),origins:originsDefault,selection:[],active:null,changed:false};
  }
  const slot=Math.max(0,Math.min(palette.length,targetSlot));
  const items=palette.map((color,origin)=>({color,origin}));
  if(copy){
    const copied=selected.map(index=>({color:palette[index],origin:null}));
    const next=[...items.slice(0,slot),...copied,...items.slice(slot)];
    return{
      colors:next.map(it=>it.color),
      origins:next.map(it=>it.origin),
      selection:copied.map((_,i)=>slot+i),
      active:slot,
      changed:true
    };
  }
  const remaining=items.filter(it=>!selectedSet.has(it.origin));
  const moved=items.filter(it=>selectedSet.has(it.origin));
  const insertAt=remaining.filter(it=>it.origin<slot).length;
  const next=[...remaining.slice(0,insertAt),...moved,...remaining.slice(insertAt)];
  const origins=next.map(it=>it.origin);
  const changed=origins.some((origin,i)=>origin!==i);
  return{
    colors:next.map(it=>it.color),
    origins,
    selection:moved.map((_,i)=>insertAt+i),
    active:insertAt,
    changed
  };
}

export function resizePaletteEntries(palette,newSize,{transparentIndex=null,fill='#000000'}={}){
  const minSize=Number.isInteger(transparentIndex)&&transparentIndex>=0?transparentIndex+1:1;
  const size=Math.max(minSize,Math.min(65536,Math.round(newSize)));
  const colors=palette.slice(0,size);
  const origins=colors.map((_,i)=>i);
  while(colors.length<size){colors.push(fill);origins.push(null);}
  return{colors,origins,changed:size!==palette.length};
}

export function pastePaletteEntries(palette,selectedIndices,clipColors){
  if(!clipColors.length){
    return{colors:palette.slice(),origins:palette.map((_,i)=>i),selection:selectedIndices.slice(),active:selectedIndices[0]??null,count:0};
  }
  const normalized=clipColors.map(normalizeColor);
  const sorted=[...new Set(selectedIndices)].filter(i=>Number.isInteger(i)&&i>=0&&i<palette.length).sort((a,b)=>a-b);
  const colors=palette.slice(),origins=palette.map((_,i)=>i);
  if(!sorted.length){
    const start=colors.length,selection=[];
    for(const c of normalized){selection.push(colors.length);colors.push(c);origins.push(null);}
    return{colors,origins,selection,active:selection[selection.length-1],count:normalized.length,start};
  }
  const targets=[...sorted];
  let cursor=targets[targets.length-1]+1;
  while(targets.length<normalized.length){targets.push(cursor++);}
  for(let i=0;i<normalized.length;i++){
    const idx=targets[i];
    if(idx<colors.length){
      colors[idx]=normalized[i];
    }else{
      while(colors.length<idx){colors.push('#000000');origins.push(null);}
      colors.push(normalized[i]);origins.push(null);
    }
  }
  return{colors,origins,selection:targets.slice(0,normalized.length),active:targets[Math.min(targets.length,normalized.length)-1],count:normalized.length};
}

export function paletteOutlineEdgeHit(point,boxes,selectedSet,band=5){
  if(!selectedSet?.size||!boxes?.length)return false;
  const occupied=new Set();
  for(const box of boxes)if(selectedSet.has(box.index))occupied.add(`${box.col},${box.row}`);
  const has=(col,row)=>occupied.has(`${col},${row}`);
  const x=point.x,y=point.y;
  for(const box of boxes){
    if(!selectedSet.has(box.index))continue;
    const {col,row,left,top,right,bottom}=box;
    if(!has(col,row-1)&&x>=left-band&&x<=right+band&&Math.abs(y-top)<=band)return true;
    if(!has(col,row+1)&&x>=left-band&&x<=right+band&&Math.abs(y-bottom)<=band)return true;
    if(!has(col-1,row)&&y>=top-band&&y<=bottom+band&&Math.abs(x-left)<=band)return true;
    if(!has(col+1,row)&&y>=top-band&&y<=bottom+band&&Math.abs(x-right)<=band)return true;
  }
  return false;
}

export function spectrumColorAt(nx,ny,a=255){
  const u=Math.max(0,Math.min(1,nx)),v=Math.max(0,Math.min(1,ny));
  const h=u*360;
  const s=v<=0.5?v*2*100:100;
  const val=v<=0.5?100:(1-v)*2*100;
  return fromHsv({h,s,v:val,a});
}

export function spectrumCoordsFor(hex){
  const {h,s,v}=hsv(hex);
  const nx=Math.max(0,Math.min(1,h/360));
  let ny=0.5;
  if(v>=99.5&&s<100)ny=(s/100)*0.5;
  else if(s>=99.5&&v<100)ny=1-(v/100)*0.5;
  else ny=v<=50?1-(v/100)*0.5:(s/100)*0.5;
  return{nx,ny:Math.max(0,Math.min(1,ny))};
}

export function wheelHitAt(dx,dy,outerRadius,innerRatio=0.76,squareScale=0.92){
  const dist=Math.hypot(dx,dy);
  const innerRadius=outerRadius*innerRatio;
  if(dist<=outerRadius&&dist>=innerRadius){
    const angle=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
    return{zone:'ring',h:Math.round(angle)%360};
  }
  const half=innerRadius*Math.SQRT1_2*squareScale;
  if(Math.abs(dx)<=half&&Math.abs(dy)<=half){
    const s=Math.round(Math.max(0,Math.min(1,(dx+half)/(2*half)))*100);
    const v=Math.round(Math.max(0,Math.min(1,(half-dy)/(2*half)))*100);
    return{zone:'square',s,v};
  }
  return null;
}
