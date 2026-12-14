import {detectWithAlgorithm,pixelateImage,manualPixelGrid,removeBackground} from '../node_modules/@xprite/pixelate/dist/index.js';

import {extractPalette,rgba} from './colors.js';
import {rgbaPixels} from './formats/animation.js';
import {blitRaster,resizeRaster} from './raster-pixels.js';
import {spriteSize} from './canvas-commands.js';
import {celProperty,setCelProperty} from './cel-properties.js';
import {finalizeBackground} from './layer-types.js';
import {applyIndexedPalette,canonicalizeColors,modeOf} from './color-modes.js';
import {materializeDocumentPixels} from './pixel-storage.js';

export const MAX_REPAIR_TARGET_SIZE=512;

export function repairTargetMaxSize(mode){
 return mode==='recover-grid'?MAX_REPAIR_TARGET_SIZE:null;
}

export function defaultRepairTargetSize(width,height,maxDefault=64){
 const scale=Math.min(1,maxDefault/Math.max(width,height));
 return{targetWidth:Math.max(1,Math.min(MAX_REPAIR_TARGET_SIZE,Math.round(width*scale))),targetHeight:Math.max(1,Math.min(MAX_REPAIR_TARGET_SIZE,Math.round(height*scale)))};
}

export function proportionalTargetSize(axis,value,sourceWidth,sourceHeight,maxSize=MAX_REPAIR_TARGET_SIZE){
 const raw=Number(value);
 if(!Number.isFinite(raw))return null;
 const typed=Math.round(raw);
 if(typed<1)return null;
 const w=axis==='width'?typed:(typed*sourceWidth)/sourceHeight;
 const h=axis==='width'?(typed*sourceHeight)/sourceWidth:typed;
 const scale=maxSize?Math.min(1,maxSize/Math.max(w,h)):1;
 const clamp=n=>Math.max(1,maxSize?Math.min(maxSize,n):n);
 return{targetWidth:clamp(Math.round(w*scale)),targetHeight:clamp(Math.round(h*scale))};
}

export function applyLayerPixelRepair(doc,{frame,layer,result,placement='fit-canvas',applyPalette=false}){
 materializeDocumentPixels(doc);
 if(placement==='resize-canvas'&&(result.width!==doc.width||result.height!==doc.height)){
  spriteSize(doc,result.width,result.height,'nearest');
 }
 let targetData;
 if(result.width===doc.width&&result.height===doc.height){
  targetData=result.data;
 }else if(placement==='fit-canvas'){
  targetData=resizeRaster(result,doc.width,doc.height).data;
 }else{
  const buffer=new Uint8ClampedArray(doc.width*doc.height*4);
  const ox=Math.floor((doc.width-result.width)/2),oy=Math.floor((doc.height-result.height)/2);
  const sx=Math.max(0,-ox),sy=Math.max(0,-oy),dx=Math.max(0,ox),dy=Math.max(0,oy);
  const w=Math.min(result.width-sx,doc.width-dx),h=Math.min(result.height-sy,doc.height-dy);
  if(w>0&&h>0)blitRaster({width:doc.width,height:doc.height,data:buffer},result,{x:sx,y:sy,w,h},{x:dx,y:dy,w,h});
  targetData=buffer;
 }
 const p=celProperty(doc,frame,layer);
 if(p.x||p.y||p.width!==doc.width||p.height!==doc.height){
  setCelProperty(doc,frame,layer,{x:0,y:0,width:doc.width,height:doc.height});
 }
 delete doc.frames[frame].links?.[doc.layers[layer].id];
 doc.frames[frame].cels[layer]=rgbaPixels(targetData);
 if(doc.frames[frame].indices)doc.frames[frame].indices[layer]=null;
 finalizeBackground(doc);
 if(applyPalette&&result.palette?.length)applyIndexedPalette(doc,result.palette);
 canonicalizeColors(doc);
 return doc;
}

export function repairPalette(data){
 const colors=extractPalette(data).map(color=>{
  const {r,g,b,a}=rgba(color),v=Math.max(r,g,b),delta=v-Math.min(r,g,b),s=v?delta/v:0;
  let h=0;
  if(delta){h=v===r?(g-b)/delta:v===g?(b-r)/delta+2:(r-g)/delta+4;h=(h*60+360)%360;}
  // 30-degree hue families wrap around red; neutral colors form their own ramp.
  return{color,group:s===0?12:Math.floor(((h+15)%360)/30),v,s,h,a};
 });
 colors.sort((a,b)=>a.group-b.group||b.v-a.v||b.s-a.s||a.h-b.h||b.a-a.a||a.color.localeCompare(b.color));
 return colors.length?colors.map(entry=>entry.color):['#00000000'];
}

export const REPAIR_MIMES=['image/png','image/jpeg','image/webp','image/bmp'];
export function imageMime(name){return({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',bmp:'image/bmp'})[name.split('.').pop().toLowerCase()]||null;}
export function canRepairImage(file){return file.type==='image'&&REPAIR_MIMES.includes(file.mime||imageMime(file.name||''));}

export const REPAIR_SIZE_PRESETS=[16,32,64,128,256,512];

export const REPAIR_DEFAULTS={
 mode:'recover-grid',
 findMethod:'auto',
 gridSource:'uniform-grid',
 algorithm:'auto',
 convertAlgorithm:'pixeloe-lines',
 autoGrid:true,
 manual:false,
 cellWidth:8,
 cellHeight:8,
 targetWidth:64,
 targetHeight:64,
 colorPicker:'two-stage',
 method:'structure',
 blockPicker:false,
 prepass:'none',
 lineGuide:'replace',
 outlineStrength:0,
 alphaMode:'premultiplied',
 removeBackground:false,
 preserveDimensions:false,
 removeNoise:false,
 reduceColors:false,
 adaptive:false,
 maxColors:16,
 dither:'none',
 palettePreset:'auto',
 paletteColors:null,
 autoFallback:false
};

export function resolveRepairAlgorithm(settings){
 const method=settings.findMethod||settings.algorithm||'auto';
 return method==='uniform-grid'?(settings.gridSource||'uniform-grid'):method;
}

export function resolveConvertOptions(settings){
 const alg=settings.convertAlgorithm||settings.method||'pixeloe-lines';
 if(alg==='pixeloe-lines')return{prepass:'pixeloe-lines',lineGuide:settings.lineGuide||'replace',colorPicker:'contrast',blockPicker:true,method:'structure',outlineStrength:0};
 if(alg==='pixeloe')return{prepass:'pixeloe',lineGuide:'replace',colorPicker:'contrast',blockPicker:true,method:'structure',outlineStrength:0};
 return{prepass:settings.prepass||'none',lineGuide:settings.lineGuide||'replace',method:alg,blockPicker:!!settings.blockPicker,colorPicker:settings.colorPicker||'two-stage',outlineStrength:settings.outlineStrength??0};
}

export function repairPixels(image,settings={}){
 const s={...REPAIR_DEFAULTS,...settings};
 const input=s.removeBackground?removeBackground(image):image;
 const isManual=settings.manual!==undefined?!!settings.manual:settings.autoGrid!==undefined?!settings.autoGrid:false;
 const effectiveAlgorithm=settings.findMethod!==undefined?resolveRepairAlgorithm(s):s.algorithm;
 let effectiveMode=s.mode,grid,fellBackToConvert=false;
 if(effectiveMode==='recover-grid'){
  grid=isManual?manualPixelGrid(input,s.cellWidth,s.cellHeight):detectWithAlgorithm(input,effectiveAlgorithm,{width:s.targetWidth,height:s.targetHeight});
  if(grid.reliable===false){
   if(s.autoFallback&&effectiveAlgorithm==='auto'){effectiveMode='convert';grid=undefined;fellBackToConvert=true;}
   else throw new Error('未检测到可靠像素网格，请关闭“自动网格”手动指定图块尺寸，或切换为“像素化”模式。');
  }
 }
 const conv=effectiveMode==='convert'
  ?(settings.convertAlgorithm===undefined&&settings.method!==undefined
   ?{prepass:s.prepass,lineGuide:s.lineGuide,method:s.method,blockPicker:s.blockPicker,colorPicker:s.colorPicker,outlineStrength:s.outlineStrength}
   :resolveConvertOptions(s))
  :{prepass:s.prepass,lineGuide:s.lineGuide,method:s.method,blockPicker:s.blockPicker,colorPicker:s.colorPicker,outlineStrength:s.outlineStrength};
 let paletteSnap;
 if(s.reduceColors){
  if(Array.isArray(s.paletteColors)&&s.paletteColors.length){
   const palette=s.paletteColors.map(hex=>{const c=rgba(hex);return[c.r,c.g,c.b,c.a];}).filter(c=>c[3]>0);
   if(palette.length)paletteSnap={palette,dither:s.dither};
  }
  if(!paletteSnap){
   paletteSnap=s.adaptive?{adaptive:true,dither:s.dither}:{colors:Math.max(2,Math.min(256,Math.round(s.maxColors))),dither:s.dither};
  }
 }
 const output=pixelateImage(input,{mode:effectiveMode,algorithm:effectiveAlgorithm,grid,colorPicker:conv.colorPicker,targetWidth:s.targetWidth,targetHeight:s.targetHeight,method:conv.method,blockPicker:conv.blockPicker,prepass:conv.prepass,lineGuide:conv.lineGuide,outlineStrength:conv.outlineStrength,preserveDimensions:s.preserveDimensions,removeNoise:s.removeNoise,alphaMode:s.alphaMode,...(paletteSnap?{paletteSnap}:{})});
 return{...output,palette:s.reduceColors?repairPalette(output.data):null,grid:grid?{width:grid.width,height:grid.height,confidence:grid.confidence}:null,effectiveMode,fellBackToConvert};
}
