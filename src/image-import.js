import {createImportPreview,previewMarkup} from './import-preview.js';
import {createDocument,assertCapacity} from './model.js';
import {sheetImportPlan} from './formats/sprite-sheet.js';
import {canRepairImage,imageMime,REPAIR_DEFAULTS,REPAIR_SIZE_PRESETS,defaultRepairTargetSize,proportionalTargetSize,repairTargetMaxSize} from './pixel-repair.js';
import {listPaletteLibrary,paletteById} from './palette-library.js';
import {createRepairClient} from './pixel-repair-client.js';
import {blitRaster,loadRaster,resizeRaster,showRaster} from './raster-pixels.js';
import {rgbaPixels} from './formats/animation.js';
import {PROCESSING_MESSAGES} from './processing-state.js';

export const PROCESSING_OPTION_LABELS={"auto": "自动", "edge-grid": "灵活网格", "uniform-grid": "固定网格", "frame-lattice": "整图", "pitch-lattice": "像素间距", "color-period": "颜色周期", "border-runs": "边框色段", "edge-spacing": "边界间距", "custom-size": "自定义大小", "most-common": "最常见颜色", "average": "平均颜色", "median": "中位颜色", "k-means": "K 均值聚类", "contrast": "对比度", "nearest": "最近邻", "structure": "保留结构", "two-stage": "双阶段", "dual-rt-two-stage": "双向双阶段", "box": "区域平均", "most-frequent": "最高频颜色", "dominant": "主色", "none": "关", "pixeloe": "PixelOE", "pixeloe-lines": "PixelOE + 线条轮廓", "union": "联合引导", "replace": "替换引导", "ordered": "有序抖动", "floyd-steinberg": "Floyd–Steinberg"};

const select=(name,label,items,selected=null)=>`<label>${label}<select name="repair.${name}">${items.map(item=>{const[value,text]=Array.isArray(item)?item:[item,PROCESSING_OPTION_LABELS[item]];return`<option value="${value}"${value===selected?' selected':''}>${text}</option>`;}).join('')}</select></label>`;
const number=(name,label,min,max,value,step=1,list='')=>`<label>${label}<input name="repair.${name}" type="number" min="${min}" max="${max}" step="${step}" value="${value}"${list?` list="${list}"`:''} required></label>`;
const checkbox=(name,label,checked=false)=>`<label><input name="repair.${name}" type="checkbox"${checked?' checked':''}>${label}</label>`;
export function repairFields(){
 const paletteItems=[['auto','自动'],...listPaletteLibrary().map(entry=>[entry.id,entry.name])];
 const sizeList=`<datalist id="repair-size-presets">${REPAIR_SIZE_PRESETS.map(size=>`<option value="${size}">${size} px</option>`).join('')}</datalist>`;
 return '<details id="repair-advanced" hidden><summary>像素处理设置</summary>'+sizeList+'<div class="repair-groups">'+
 '<fieldset class="repair-group"><legend>像素</legend><div class="repair-settings">'+
 select('mode','处理模式',[['recover-grid','像素修复'],['convert','像素化']],'recover-grid')+
 select('findMethod','查找像素的方式',[['auto','自动'],['uniform-grid','固定网格'],['edge-grid','灵活网格'],['custom-size','自定义大小']],'auto')+
 select('gridSource','网格来源',[['uniform-grid','边缘'],['frame-lattice','整图'],['pitch-lattice','像素间距'],['color-period','颜色周期'],['border-runs','边框色段'],['edge-spacing','边界间距']],'uniform-grid')+
 select('convertAlgorithm','算法',[['pixeloe-lines','PixelOE + 线条轮廓'],['pixeloe','PixelOE'],['structure','保留结构'],['dominant','主色'],['most-frequent','最高频颜色'],['box','区域平均'],['nearest','最近邻'],['two-stage','双阶段']],'pixeloe-lines')+
 select('lineGuide','线稿引导',[['replace','替换引导'],['union','联合引导']],'replace')+
 number('targetWidth','宽度',1,512,64,1,'repair-size-presets')+
 number('targetHeight','高度',1,512,64,1,'repair-size-presets')+
 '</div></fieldset>'+
 '<fieldset class="repair-group"><legend>颜色</legend><div class="repair-settings">'+
 select('palettePreset','调色板预设',paletteItems,'auto')+
 number('maxColors','颜色数',2,256,16)+
 select('dither','抖动',[['none','关'],['ordered','有序抖动'],['floyd-steinberg','Floyd–Steinberg']],'none')+
 '<div class="repair-option-row repair-color-options">'+checkbox('reduceColors','限制颜色')+checkbox('adaptive','自适应颜色数')+'</div>'+
 '</div></fieldset>'+
 '<fieldset class="repair-group"><legend>网格与采样</legend><div class="repair-settings">'+
 select('colorPicker','像素颜色',['two-stage','most-common','average','median','k-means','contrast','nearest','structure','dual-rt-two-stage'],'two-stage')+
 number('outlineStrength','轮廓保护',0,100,0)+
 number('cellWidth','图块宽度',1,128,8)+
 number('cellHeight','图块高度',1,128,8)+
 '<div class="repair-option-row">'+checkbox('autoGrid','自动网格',true)+checkbox('blockPicker','按块采色')+'</div>'+
 '</div></fieldset>'+
 '<fieldset class="repair-group"><legend>输出</legend><div class="repair-settings">'+
 '<div class="repair-option-row">'+checkbox('removeBackground','去除纯色背景')+checkbox('removeNoise','去除噪点')+checkbox('preserveDimensions','保持原始尺寸')+'</div>'+
 '</div></fieldset>'+
 '</div></details>';
}

export function repairControlVisibility(settings){
 const recover=settings.mode==='recover-grid',autoGrid=recover&&!!settings.autoGrid;
 const pixeloe=!recover&&(settings.convertAlgorithm==='pixeloe-lines'||settings.convertAlgorithm==='pixeloe');
 return{
  mode:true,
  findMethod:autoGrid,
  gridSource:autoGrid&&settings.findMethod==='uniform-grid',
  convertAlgorithm:!recover,
  lineGuide:!recover&&settings.convertAlgorithm==='pixeloe-lines',
  targetWidth:true,
  targetHeight:true,
  reduceColors:true,
  palettePreset:!!settings.reduceColors,
  adaptive:!!settings.reduceColors&&settings.palettePreset==='auto',
  maxColors:!!settings.reduceColors&&settings.palettePreset==='auto'&&!settings.adaptive,
  dither:!!settings.reduceColors,
  autoGrid:recover,
  cellWidth:recover&&!autoGrid,
  cellHeight:recover&&!autoGrid,
  blockPicker:!recover&&!pixeloe,
  colorPicker:recover||(!recover&&!pixeloe&&!!settings.blockPicker),
  outlineStrength:!recover&&!pixeloe&&!settings.blockPicker,
  removeBackground:true,
  removeNoise:true,
  preserveDimensions:true
 };
}

export function syncRepairControls(form){
 const settings=repairSettings(form),vis=repairControlVisibility(settings),active=(form.elements.processing?.value??'repair')==='repair',maxSize=repairTargetMaxSize(settings.mode);
 for(const name of ['repair.targetWidth','repair.targetHeight']){
  const el=form.elements[name];
  if(!el)continue;
  if(maxSize==null)el.removeAttribute('max');
  else el.max=String(maxSize);
 }
 for(const control of form.querySelectorAll('#repair-advanced [name^="repair."]')){
  const key=control.name.slice(7),visible=vis[key]!==false,label=control.closest('label');
  control.disabled=!active||!visible;
  if(label)label.hidden=!visible;
 }
 for(const row of form.querySelectorAll('#repair-advanced .repair-option-row')){
  row.hidden=[...row.querySelectorAll('label')].every(label=>label.hidden);
 }
 for(const group of form.querySelectorAll('#repair-advanced .repair-group')){
  group.hidden=[...group.querySelectorAll('label')].every(label=>label.hidden);
 }
}

const REPAIR_FIELD_KEYS=['mode','findMethod','gridSource','convertAlgorithm','lineGuide','targetWidth','targetHeight','palettePreset','maxColors','dither','reduceColors','adaptive','colorPicker','outlineStrength','cellWidth','cellHeight','autoGrid','blockPicker','removeBackground','removeNoise','preserveDimensions'];

export function repairSettings(form){
 const settings={...REPAIR_DEFAULTS};
 for(const key of REPAIR_FIELD_KEYS){
  const el=form.elements['repair.'+key];
  if(!el)continue;
  settings[key]=typeof REPAIR_DEFAULTS[key]==='boolean'?el.checked:typeof REPAIR_DEFAULTS[key]==='number'?+el.value:el.value;
 }
 settings.manual=!settings.autoGrid;
 settings.algorithm=settings.findMethod==='uniform-grid'?settings.gridSource:settings.findMethod;
 settings.paletteColors=settings.reduceColors&&settings.palettePreset!=='auto'?paletteById(settings.palettePreset)?.colors||null:null;
 settings.autoFallback=settings.mode==='recover-grid'&&settings.autoGrid&&settings.findMethod==='auto';
 return settings;
}

function bindRepairSession({form,$,original,previewView,showError,isActive,onBeforeResult,onResult,onReset,onPreviewUpdate,errorStatusText}){
 let loading=false,ready=true,lastRequestedKey='',pendingSettings=null,hasPendingTargetEdit=false,originalCanvas=null;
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
   if(result.fellBackToConvert){
    form.elements['repair.mode'].value='convert';
    syncRepairControls(form);
    lastRequestedKey=JSON.stringify(repairSettings(form));
   }else if(used?.mode==='recover-grid'&&used.autoGrid&&used.findMethod!=='custom-size'&&document.activeElement!==targetWidthEl&&document.activeElement!==targetHeightEl&&!hasPendingTargetEdit){
    targetWidthEl.value=String(Math.max(1,Math.min(512,result.width)));
    targetHeightEl.value=String(Math.max(1,Math.min(512,result.height)));
    syncCommittedTarget();
    lastRequestedKey=JSON.stringify(repairSettings(form));
   }
   ready=true;
   $('repair-status').textContent=result.fellBackToConvert
    ?`未检测到可靠像素网格，已自动切换为像素化 · ${result.width} × ${result.height} px`
    :`像素处理完成 · ${result.width} × ${result.height} px`;
   originalCanvas??=showRaster(document.createElement('canvas'),original);
   previewView.setCompare(originalCanvas);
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
  const next=proportionalTargetSize(axis,input.value,original.width,original.height,repairTargetMaxSize(form.elements['repair.mode']?.value));
  if(!next){showInvalid();return false;}
  targetWidthEl.value=String(next.targetWidth);targetHeightEl.value=String(next.targetHeight);
  syncCommittedTarget();
  if(form.elements['repair.mode'].value==='recover-grid'){
   form.elements['repair.autoGrid'].checked=true;form.elements['repair.findMethod'].value='custom-size';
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
  const maxSize=target.name==='repair.mode'?repairTargetMaxSize(target.value):null;
  if(maxSize!=null&&(+targetWidthEl.value>maxSize||+targetHeightEl.value>maxSize)){
   const axis=+targetWidthEl.value>=+targetHeightEl.value?'width':'height';
   const clamped=proportionalTargetSize(axis,axis==='width'?targetWidthEl.value:targetHeightEl.value,original.width,original.height,maxSize);
   if(clamped){targetWidthEl.value=String(clamped.targetWidth);targetHeightEl.value=String(clamped.targetHeight);syncCommittedTarget();}
  }
  request({deduplicate});
  return true;
 };
 const reset=()=>{lastRequestedKey='';pendingSettings=null;hasPendingTargetEdit=false;clearPalette();client.cancel();previewView.setCompare(null);previewView.clear();ready=true;$('repair-status').textContent='';onReset?.();};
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
     if(active){if(!repairActive){repairActive=true;repair.initTargetSize();}$('repair-advanced').open=true;repair.request({deduplicate});}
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
