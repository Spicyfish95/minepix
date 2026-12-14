import {createImportPreview,previewMarkup} from './import-preview.js';
import {createDocument,assertCapacity} from './model.js';
import {sheetImportPlan} from './formats/sprite-sheet.js';
import {canRepairImage,imageMime,REPAIR_DEFAULTS,defaultRepairTargetSize,proportionalTargetSize} from './pixel-repair.js';
import {createRepairClient} from './pixel-repair-client.js';
import {blitRaster,loadRaster,resizeRaster,showRaster} from './raster-pixels.js';
import {rgbaPixels} from './formats/animation.js';
import {PROCESSING_MESSAGES} from './processing-state.js';

export const PROCESSING_OPTION_LABELS={"auto": "自动", "edge-grid": "边缘网格", "uniform-grid": "均匀网格", "frame-lattice": "边框格点", "pitch-lattice": "间距格点", "color-period": "颜色周期", "border-runs": "边界连续段", "edge-spacing": "边缘间距", "custom-size": "自定义尺寸", "resize": "缩放", "most-common": "最常见颜色", "average": "平均颜色", "median": "中位颜色", "k-means": "K 均值聚类", "contrast": "对比度", "nearest": "最近邻", "structure": "保留结构", "two-stage": "双阶段", "dual-rt-two-stage": "双向双阶段", "box": "区域平均", "most-frequent": "最高频颜色", "dominant": "主色", "none": "无", "pixeloe": "PixelOE 轮廓", "pixeloe-lines": "PixelOE 线条轮廓", "union": "联合引导", "replace": "替换引导", "straight": "直通 Alpha", "premultiplied": "预乘 Alpha", "ordered": "有序抖动", "floyd-steinberg": "Floyd–Steinberg 抖动"};

const select=(name,label,items)=>`<label>${label}<select name="repair.${name}">${items.map(item=>{const[value,text]=Array.isArray(item)?item:[item,PROCESSING_OPTION_LABELS[item]];return`<option value="${value}">${text}</option>`;}).join('')}</select></label>`;
const number=(name,label,min,max,value,step=1)=>`<label>${label}<input name="repair.${name}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" required></label>`;
const checkbox=(name,label)=>`<label><input name="repair.${name}" type="checkbox">${label}</label>`;
export function repairFields(){return '<details id="repair-advanced" hidden><summary>高级设置</summary><div class="repair-groups"><fieldset class="repair-group"><legend>处理方式</legend><div class="repair-settings">'+
 select('mode','处理模式',[['recover-grid','恢复像素网格'],['convert','转为像素画']])+
 '</div></fieldset><fieldset class="repair-group"><legend>网格与尺寸</legend><div class="repair-settings">'+
 select('algorithm','网格算法',['auto','edge-grid','uniform-grid','frame-lattice','pitch-lattice','color-period','border-runs','edge-spacing','custom-size'])+
 number('targetWidth','目标宽度',1,512,64)+number('targetHeight','目标高度',1,512,64)+
 '<div class="repair-option-row">'+checkbox('manual','指定网格尺寸')+number('cellWidth','网格宽',1,128,8)+number('cellHeight','网格高',1,128,8)+'</div>'+
 '</div></fieldset><fieldset class="repair-group"><legend>采样与轮廓</legend><div class="repair-settings">'+
 select('method','缩小采样',['structure','nearest','box','most-frequent','dominant','two-stage'])+
 select('prepass','轮廓预处理',['none','pixeloe','pixeloe-lines'])+select('lineGuide','线稿引导',['union','replace'])+
 number('outlineStrength','轮廓保护',0,100,0)+
 '<div class="repair-option-row">'+checkbox('blockPicker','转换时按块采色')+select('colorPicker','每格采色',['most-common','average','median','k-means','contrast','nearest','structure','two-stage','dual-rt-two-stage'])+'</div>'+
 '<div class="repair-option-row">'+checkbox('removeNoise','去除相近颜色噪点')+'</div>'+
 '</div></fieldset><fieldset class="repair-group"><legend>输出与颜色</legend><div class="repair-settings">'+
 select('alphaMode','透明度采样',['straight','premultiplied'])+
 '<div class="repair-option-row">'+checkbox('preserveDimensions','保持原图尺寸')+'</div>'+
 '<div class="repair-option-row repair-color-options">'+checkbox('reduceColors','限制颜色')+checkbox('adaptive','自适应颜色数量')+
 number('maxColors','最大颜色数',1,256,16)+select('dither','限色抖动',['none','ordered','floyd-steinberg'])+'</div>'+
 '</div></fieldset></div><details class="repair-unlock-help"><summary>参数启用条件</summary><ul id="repair-unlock-hints"></ul></details><p class="muted">恢复模式使用网格算法、网格尺寸与每格采色；转换模式使用目标尺寸和缩小采样。自定义尺寸算法也使用目标宽高。限色抖动仅在限制颜色开启时生效。</p></details>';}

export function repairControlReasons(settings){
 const recover=settings.mode==='recover-grid',manual=recover&&settings.manual;
 return{
  manual:recover?'':'将处理模式切换为“恢复像素网格”',
  algorithm:!recover?'将处理模式切换为“恢复像素网格”':manual?'关闭“指定网格尺寸”，使用自动网格算法':'',
  cellWidth:manual?'':'选择“恢复像素网格”并开启“指定网格尺寸”',cellHeight:manual?'':'选择“恢复像素网格”并开启“指定网格尺寸”',
  blockPicker:recover?'将处理模式切换为“转为像素画”':'',
  colorPicker:!recover&&!settings.blockPicker?'开启“转换时按块采色”，或切换为“恢复像素网格”':'',
  method:recover?'选择“转为像素画”并关闭“转换时按块采色”':settings.blockPicker?'关闭“转换时按块采色”':'',
  adaptive:settings.reduceColors?'':'开启“限制颜色”',maxColors:settings.reduceColors?'':'开启“限制颜色”',dither:settings.reduceColors?'':'开启“限制颜色”',
  lineGuide:settings.prepass==='pixeloe-lines'?'':'将轮廓预处理切换为“PixelOE 线条轮廓”'
 };
}

export function syncRepairControls(form){
 const reasons=repairControlReasons(repairSettings(form)),active=(form.elements.processing?.value??'repair')==='repair',hints=form.querySelector('#repair-unlock-hints');hints.replaceChildren();
 for(const key of Object.keys(REPAIR_DEFAULTS)){
  const control=form.elements['repair.'+key],reason=reasons[key]||'',label=control.closest('label');
  control.disabled=!active||!!reason;label.title=reason;control.title=reason;
  if(active&&reason){const item=document.createElement('li'),caption=[...label.childNodes].filter(node=>node!==control).map(node=>node.textContent).join('').trim();item.textContent=caption+'：'+reason;hints.append(item);}
 }
}

export function repairSettings(form){
 return Object.fromEntries(Object.entries(REPAIR_DEFAULTS).map(([key,value])=>{const el=form.elements['repair.'+key];return[key,typeof value==='boolean'?el.checked:typeof value==='number'?+el.value:el.value];}));
}

function bindRepairSession({form,$,original,previewView,showError,isActive,onBeforeResult,onResult,onReset,onPreviewUpdate,errorStatusText}){
 let loading=false,ready=true,lastRequestedKey='',pendingSettings=null,hasPendingTargetEdit=false;
 const targetWidthEl=form.elements['repair.targetWidth'],targetHeightEl=form.elements['repair.targetHeight'];
 let committedTarget={width:'',height:''};
 const syncCommittedTarget=()=>{committedTarget={width:targetWidthEl.value,height:targetHeightEl.value};hasPendingTargetEdit=false;};
 const initTargetSize=()=>{
  const size=defaultRepairTargetSize(original.width,original.height);
  targetWidthEl.value=String(size.targetWidth);targetHeightEl.value=String(size.targetHeight);
  syncCommittedTarget();
 };
 const clearPalette=()=>{onBeforeResult?.();$('repair-palette').hidden=true;$('repair-palette-colors').replaceChildren();};
 const showPalette=palette=>{
  clearPalette();if(!palette)return null;
  $('repair-palette-count').textContent=palette.length;
  for(const color of palette){const item=document.createElement('li'),swatch=document.createElement('span'),code=document.createElement('code');swatch.className='repair-palette-swatch';swatch.style.backgroundColor=color;code.textContent=color;item.append(swatch,code);$('repair-palette-colors').append(item);}
  $('repair-palette').hidden=false;
  return palette;
 };
 const setSubmitDisabled=()=>{if(isActive())$('modal-submit').disabled=loading||!ready;};
 const showInvalid=(message='请填写有效的高级设置参数')=>{
  lastRequestedKey='';pendingSettings=null;client.cancel();ready=false;previewView.clear();
  $('modal-submit').disabled=true;$('modal-error').textContent=message;$('repair-status').textContent=message;
 };
 const client=createRepairClient({
  onStatus:stage=>{
   previewView.setStatus(stage);
   if(isActive()&&loading)$('repair-status').textContent=PROCESSING_MESSAGES[stage]||stage||'';
  },
  onState(value){
   loading=value;$('sheet-import-preview').setAttribute('aria-busy',String(value));$('repair-status').classList.toggle('loading',value);
   if(value){clearPalette();ready=false;previewView.loading();$('sheet-import-info').textContent='';$('modal-error').textContent='';$('repair-status').textContent=PROCESSING_MESSAGES.queued;}
   setSubmitDisabled();
  },
  onResult(result){
   const used=pendingSettings;pendingSettings=null;
   const palette=showPalette(result.palette);
   if(used?.mode==='recover-grid'&&!used.manual&&used.algorithm!=='custom-size'&&document.activeElement!==targetWidthEl&&document.activeElement!==targetHeightEl&&!hasPendingTargetEdit){
    targetWidthEl.value=String(Math.max(1,Math.min(512,result.width)));
    targetHeightEl.value=String(Math.max(1,Math.min(512,result.height)));
    syncCommittedTarget();
    lastRequestedKey=JSON.stringify(repairSettings(form));
   }
   ready=true;$('repair-status').textContent=`像素处理完成 · ${result.width} × ${result.height} px`;
   onResult(result,palette);onPreviewUpdate();setSubmitDisabled();
  },
  onError(error){
   lastRequestedKey='';pendingSettings=null;clearPalette();ready=false;previewView.clear();
   $('modal-submit').disabled=true;$('repair-status').textContent=errorStatusText;$('modal-error').textContent=error.message;
   showError('像素处理失败：'+error.message);
  }
 });
 const request=({deduplicate=false}={})=>{
  if(!isActive())return;
  clearPalette();syncRepairControls(form);const settings=repairSettings(form);
  if([...$('repair-advanced').querySelectorAll('input,select')].some(el=>!el.disabled&&!el.checkValidity())){showInvalid();return;}
  const key=JSON.stringify(settings);
  if(deduplicate&&key===lastRequestedKey&&(loading||ready))return;
  lastRequestedKey=key;pendingSettings=settings;
  client.request(new ImageData(original.data,original.width,original.height),settings);
 };
 const commitTargetSize=axis=>{
  const edited=hasPendingTargetEdit||targetWidthEl.value!==committedTarget.width||targetHeightEl.value!==committedTarget.height;
  hasPendingTargetEdit=false;
  if(!isActive()||!edited)return false;
  const input=axis==='width'?targetWidthEl:targetHeightEl;
  const next=proportionalTargetSize(axis,input.value,original.width,original.height);
  if(!next){showInvalid();return false;}
  targetWidthEl.value=String(next.targetWidth);targetHeightEl.value=String(next.targetHeight);
  syncCommittedTarget();
  if(form.elements['repair.mode'].value==='recover-grid'&&(form.elements['repair.manual'].checked||form.elements['repair.algorithm'].value!=='custom-size')){
   form.elements['repair.manual'].checked=false;form.elements['repair.algorithm'].value='custom-size';
  }
  request({deduplicate:true});
  return true;
 };
 const onTargetInput=()=>{hasPendingTargetEdit=true;};
 const onTargetKeyDown=axis=>event=>{if(event.key==='Enter'){event.preventDefault();commitTargetSize(axis);}};
 const onTargetBlur=axis=>()=>{commitTargetSize(axis);};
 targetWidthEl.addEventListener('input',onTargetInput);
 targetHeightEl.addEventListener('input',onTargetInput);
 const onWidthKeyDown=onTargetKeyDown('width'),onHeightKeyDown=onTargetKeyDown('height');
 const onWidthBlur=onTargetBlur('width'),onHeightBlur=onTargetBlur('height');
 targetWidthEl.addEventListener('keydown',onWidthKeyDown);
 targetHeightEl.addEventListener('keydown',onHeightKeyDown);
 targetWidthEl.addEventListener('blur',onWidthBlur);
 targetHeightEl.addEventListener('blur',onHeightBlur);
 const handleRepairControl=(target,deduplicate)=>{
  if(!target.name?.startsWith('repair.')||!isActive())return false;
  if(target===targetWidthEl||target===targetHeightEl)return true;
  request({deduplicate});
  return true;
 };
 const reset=()=>{lastRequestedKey='';pendingSettings=null;hasPendingTargetEdit=false;clearPalette();client.cancel();previewView.clear();ready=true;$('repair-status').textContent='';onReset?.();};
 const validateSubmit=()=>{
  if(!isActive())return;
  if(hasPendingTargetEdit){
   const axis=document.activeElement===targetHeightEl?'height':'width';
   commitTargetSize(axis);
  }
  if(loading||!ready)throw new Error('请等待像素处理完成后再确定');
 };
 initTargetSize();
 return{
  client,initTargetSize,request,handleRepairControl,reset,validateSubmit,clearPalette,
  isReady:()=>!loading&&ready,
  dispose(){
   targetWidthEl.removeEventListener('input',onTargetInput);targetHeightEl.removeEventListener('input',onTargetInput);
   targetWidthEl.removeEventListener('keydown',onWidthKeyDown);targetHeightEl.removeEventListener('keydown',onHeightKeyDown);
   targetWidthEl.removeEventListener('blur',onWidthBlur);targetHeightEl.removeEventListener('blur',onHeightBlur);
   client.dispose();
  }
 };
}

export async function rasterImportDocument(file,{modal,$,showError}){
 const original=await loadRaster(file.data,file.mime||imageMime(file.name)||'image/png');
 const supported=canRepairImage(file);
 let source=original,processed=false,previewView,repair=null,resultPalette=null;
 const fields='<div class="sheet-fields"><label><span id="png-width-title">导入宽度</span><input name="width" type="number" min="1" required></label><label><span id="png-height-title">导入高度</span><input name="height" type="number" min="1" required></label>'+[['offsetX','起始偏移 X'],['offsetY','起始偏移 Y'],['margin','四边边距'],['gapX','水平间距'],['gapY','垂直间距'],['count','帧数（0 为全部）']].map(([key,label])=>`<label class="sheet-only">${label}<input name="${key}" type="number" min="0" value="0" required></label>`).join('')+'<label class="sheet-only">帧时长 (ms)<input name="duration" type="number" min="20" max="10000" value="100" required></label><label class="sheet-only">排列方向<select name="order"><option value="rows">逐行</option><option value="columns">逐列</option></select></label></div>';
 const options=form=>Object.fromEntries(['width','height','offsetX','offsetY','margin','gapX','gapY','count','duration','order'].map(key=>[key,key==='order'?form.elements[key].value:+form.elements[key].value]));
 const planFor=form=>{
  if(form.elements.mode.value==='sheet')return sheetImportPlan(source.width,source.height,options(form));
  const width=+form.elements.width.value,height=+form.elements.height.value;assertCapacity(width,height,1,1);
  return{width,height,columns:1,rows:1,duration:100,rects:[{x:0,y:0,w:source.width,h:source.height}]};
 };
 const resetSize=form=>{form.elements.width.value=source.width;form.elements.height.value=source.height;};
 let resized,singleSource,selectedRaster,selectedPlan,previewCanvas,shownRaster;
 const rasterSingle=({width,height})=>{
  if(singleSource!==source||resized.width!==width||resized.height!==height){
   resized=resizeRaster(source,width,height);
   singleSource=source;
  }
  return resized;
 };
 const values=await modal(file.name.toLowerCase().endsWith('.png')?'导入 PNG':'导入图片',
  previewMarkup+'<section id="repair-palette" hidden><p>限色结果 · <span id="repair-palette-count"></span> 色 · 导入后设为当前色板</p><ul id="repair-palette-colors" aria-label="处理结果颜色列表"></ul></section><p id="sheet-import-info"></p>'+(supported?'<label>图片处理<select name="processing"><option value="normal">普通导入（默认）</option><option value="repair">像素处理</option></select></label>'+repairFields():'')+
  '<label>导入方式<select name="mode"><option value="single">单张图片</option><option value="sheet">精灵表</option></select></label>'+fields+
  '<p id="repair-status" role="status" aria-live="polite"></p>',form=>{
   previewView=createImportPreview($('image-import-preview'));
   resetSize(form);
   const isRepair=()=>form.elements.processing?.value==='repair';
   const preview=()=>{
    const single=form.elements.mode.value==='single';form.querySelectorAll('.sheet-only').forEach(label=>label.hidden=single);
    $('png-width-title').textContent=single?'导入宽度':'单帧宽';$('png-height-title').textContent=single?'导入高度':'单帧高';
    const ready=repair?repair.isReady():true;
    $('modal-submit').disabled=!ready;
    if(!ready)return;
    try{
     const plan=planFor(form);
     const raster=single?rasterSingle(plan):source;
     if(shownRaster!==raster){
      previewCanvas??=document.createElement('canvas');
      showRaster(previewCanvas,raster);shownRaster=raster;
     }
     previewView.setImage(previewCanvas,single?[]:plan.rects);
     $('sheet-import-info').textContent=single?`${processed?'处理结果':'原图'} ${source.width} × ${source.height} px → 导入 ${plan.width} × ${plan.height} px`:`${plan.columns} 列 × ${plan.rows} 行 · 导入 ${plan.rects.length} 帧；不足一帧的尾边忽略。`;
     $('modal-error').textContent='';
    }catch(error){$('modal-submit').disabled=true;$('sheet-import-info').textContent='';$('modal-error').textContent=error.message;}
   };
   if(supported){
    $('repair-advanced').querySelectorAll('input,select').forEach(el=>el.disabled=true);
    repair=bindRepairSession({
     form,$,original,previewView,showError,isActive:isRepair,errorStatusText:'像素处理失败，请调整高级设置或切换普通导入',
     onBeforeResult(){resultPalette=null;},
     onResult(result,palette){resultPalette=palette;source={width:result.width,height:result.height,data:new Uint8ClampedArray(result.data)};processed=true;if(form.elements.mode.value==='single')resetSize(form);},
     onReset(){resultPalette=null;source=original;processed=false;resetSize(form);preview();},
     onPreviewUpdate:preview
    });
   }
   let repairActive=false;
   const handleControl=(event,deduplicate)=>{
    if(event.target.name==='processing'){
     const active=isRepair();$('repair-advanced').hidden=!active;$('repair-advanced').querySelectorAll('input,select').forEach(el=>el.disabled=!active);
     if(active){if(!repairActive){repairActive=true;repair.initTargetSize();}repair.request({deduplicate});}
     else if(repairActive){repairActive=false;repair.reset();}
    }else if(!repair?.handleRepairControl(event.target,deduplicate))preview();
   };
   form.oninput=event=>handleControl(event,false);
   form.onchange=event=>handleControl(event,true);
   form.elements.mode.onchange=preview;preview();
  },()=>{
   repair?.validateSubmit();
   const form=$('modal-form');selectedPlan=planFor(form);
   if(form.elements.mode.value==='single')selectedRaster=rasterSingle(selectedPlan);
  });
 repair?.dispose();
 if(previewView){
  previewView.dispose();
  const form=$('modal-form');form.oninput=null;form.onchange=null;form.elements.mode.onchange=null;
  $('modal-submit').disabled=false;
 }
 if(!values)return null;
 const plan=selectedPlan,next=createDocument(plan.width,plan.height,file.name.replace(/\.[^.]+$/,''));
 if(resultPalette)next.palette=[...resultPalette];
 const target={width:plan.width,height:plan.height,data:selectedRaster?.data??new Uint8ClampedArray(plan.width*plan.height*4)};
 next.frames=[];
 for(const r of plan.rects){
  if(!selectedRaster)blitRaster(target,source,r,{x:0,y:0,w:r.w,h:r.h});
  next.frames.push({duration:plan.duration,cels:[rgbaPixels(target.data)]});
 }
 return {document:next,unchanged:selectedRaster===original};
}

export async function layerPixelRepairDialog({doc,pixels,modal,$,showError,message}){
 const data=new Uint8ClampedArray(doc.width*doc.height*4);
 let hasContent=false;
 for(let i=0,j=0;i<doc.width*doc.height;i++,j+=4){
  const p=pixels[i]>>>0,a=p&255;
  if(a)hasContent=true;
  data[j]=p>>>24;data[j+1]=p>>>16&255;data[j+2]=p>>>8&255;data[j+3]=a;
 }
 if(!hasContent){message('当前图层当前帧没有可处理的像素内容');return null;}
 const original={width:doc.width,height:doc.height,data};
 let processedRaster=null,resultPalette=null,previewView,repair,previewCanvas,shownRaster;
 const placedPreview=(raster,placement)=>{
  if(placement==='resize-canvas'||(raster.width===doc.width&&raster.height===doc.height))return raster;
  if(placement==='fit-canvas')return resizeRaster(raster,doc.width,doc.height);
  const buffer=new Uint8ClampedArray(doc.width*doc.height*4);
  const ox=Math.floor((doc.width-raster.width)/2),oy=Math.floor((doc.height-raster.height)/2);
  const sx=Math.max(0,-ox),sy=Math.max(0,-oy),dx=Math.max(0,ox),dy=Math.max(0,oy);
  const w=Math.min(raster.width-sx,doc.width-dx),h=Math.min(raster.height-sy,doc.height-dy);
  if(w>0&&h>0)blitRaster({width:doc.width,height:doc.height,data:buffer},raster,{x:sx,y:sy,w,h},{x:dx,y:dy,w,h});
  return{width:doc.width,height:doc.height,data:buffer};
 };
 const values=await modal('当前图层像素处理',
  previewMarkup+'<section id="repair-palette" hidden><p>限色结果 · <span id="repair-palette-count"></span> 色</p><ul id="repair-palette-colors" aria-label="处理结果颜色列表"></ul><label id="repair-apply-palette-row"><input name="applyPalette" type="checkbox">同步限色结果到当前色板</label></section><p id="sheet-import-info"></p>'+
  '<label>输出放置方式<select name="placement"><option value="fit-canvas">缩放铺满原画布</option><option value="center">居中放置到当前图层</option><option value="resize-canvas">调整画布为处理后尺寸</option></select></label>'+
  repairFields()+'<p id="repair-status" role="status" aria-live="polite"></p>',form=>{
   previewView=createImportPreview($('image-import-preview'));
   $('repair-advanced').hidden=false;$('repair-advanced').open=true;
   const placementText=()=>form.elements.placement.selectedOptions[0]?.textContent||'';
   const preview=()=>{
    const ready=repair.isReady();$('modal-submit').disabled=!ready;
    if(!ready||!processedRaster)return;
    const raster=placedPreview(processedRaster,form.elements.placement.value);
    if(shownRaster!==raster){previewCanvas??=document.createElement('canvas');showRaster(previewCanvas,raster);shownRaster=raster;}
    previewView.setImage(previewCanvas,[]);
    $('sheet-import-info').textContent=`当前图层 ${doc.width} × ${doc.height} px → 处理结果 ${processedRaster.width} × ${processedRaster.height} px · ${placementText()}`;
    $('modal-error').textContent='';
   };
   repair=bindRepairSession({
    form,$,original,previewView,showError,isActive:()=>true,errorStatusText:'像素处理失败，请调整高级设置',
    onBeforeResult(){resultPalette=null;},
    onResult(result,palette){resultPalette=palette;processedRaster={width:result.width,height:result.height,data:new Uint8ClampedArray(result.data)};},
    onPreviewUpdate:preview
   });
   const handleControl=(event,deduplicate)=>{
    if(event.target.name==='placement')preview();
    else repair.handleRepairControl(event.target,deduplicate);
   };
   form.oninput=event=>handleControl(event,false);
   form.onchange=event=>handleControl(event,true);
   repair.request();
  },()=>{repair.validateSubmit();});
 repair?.dispose();
 if(previewView){
  previewView.dispose();
  const form=$('modal-form');form.oninput=null;form.onchange=null;
  $('modal-submit').disabled=false;
 }
 if(!values||!processedRaster)return null;
 return{result:{...processedRaster,palette:resultPalette},placement:values.placement,applyPalette:!!values.applyPalette};
}
