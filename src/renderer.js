import {composite} from './model.js';
import {compositeInto as compositeRegion,indexedColors} from './compositor.js';

export {compositeRegion};

function union(a,b){
 if(!a)return b;
 const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
 return{x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}

// Reserve one RGBA buffer for the canvas and account for any editing copy.
const entryBytes=entry=>entry.byteLength*(entry.rgba?2:1);

export class FrameCache{
 constructor(budget=64*1024*1024,options={}){
  this.options=options;this.budget=budget;this.stats={full:0,partial:0,hits:0};this.clear();
 }
 clear(){this.entries=new Map();this.document=null;this.signature='';}
 get memoryBytes(){
  let bytes=0;
  for(const entry of this.entries.values())bytes+=entryBytes(entry);
  return bytes;
 }
 invalidate(index,rect=null){
  const entry=this.entries.get(index);
  if(!entry)return;
  if(!rect)this.entries.delete(index);
  else entry.dirty=union(entry.dirty,rect);
 }
 get(doc,index){
  const entry=this.#access(doc,index,false);
  this.#trim(index,false);
  return entry;
 }
 display(doc,index,draw,{playback=false}={}){
  const entry=this.#access(doc,index,playback),surface=draw(entry);
  if(playback)entry.rgba=null;
  this.#trim(index,playback);
  return surface;
 }
 #access(doc,index,playback){
  const signature=[doc.width,doc.height,doc.colorMode,doc.transparentIndex].join(':')+':'+doc.layers.map(layer=>[layer.visible,layer.opacity,layer.blendMode,layer.type,layer.parentId,layer.passThrough,layer.reference?.x,layer.reference?.y,layer.reference?.scale,layer.reference?.width,layer.reference?.height,layer.clearColor].join(',')).join(';');
  if(this.document!==doc||this.signature!==signature){this.clear();this.document=doc;this.signature=signature;}
  const frame=doc.frames[index],properties=JSON.stringify(frame.celProperties);
  const palette=doc.colorMode==='indexed'?indexedColors(doc.palette):null;
  const pixels=l=>doc.colorMode==='indexed'&&frame.indices?.[l]||frame.cels[l];
  let entry=this.entries.get(index);
  if(entry&&(entry.properties!==properties||entry.palette!==palette||entry.refs.some((cel,l)=>cel!==pixels(l))))entry=null;
  if(!entry){
   const rgba=composite(doc,index,{...this.options,indexedPalette:palette});
   entry={properties,palette,rgba,byteLength:rgba.byteLength,refs:Array.from({length:frame.cels.length},(_,l)=>pixels(l)),revision:1,updated:null};
   this.stats.full++;
  }else if(!entry.rgba&&(!playback||entry.dirty)){
   entry.rgba=composite(doc,index,{...this.options,indexedPalette:palette});
   if(entry.dirty){entry.dirty=null;entry.updated=null;entry.revision++;}
   this.stats.full++;
  }else if(entry.dirty){
   entry.updated=compositeRegion(doc,index,entry.dirty,entry.rgba,{...this.options,indexedPalette:palette});
   entry.dirty=null;entry.revision++;this.stats.partial++;
  }else{
   this.stats.hits++;
   if(playback)return entry;
  }
  this.entries.delete(index);
  this.entries.set(index,entry);
  return entry;
 }
 #trim(index,playback){
  let bytes=this.memoryBytes;
  if(bytes<=this.budget||this.entries.size<2)return;
  const keys=[...this.entries.keys()].filter(key=>key!==index);
  // Replace the newest inserted frame during playback, so a loop larger
  // than the budget keeps its earlier frames instead of evicting all of them.
  if(playback)keys.reverse();
  for(const key of keys){
   bytes-=entryBytes(this.entries.get(key));
   this.entries.delete(key);
   if(bytes<=this.budget)break;
  }
 }
}
