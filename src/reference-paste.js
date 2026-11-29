import {isTextTarget} from './interaction.js';

async function readPastedImages(files){
 const images=[];
 for(const file of files){
  const bytes=new Uint8Array(await file.arrayBuffer());
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
  images.push({name:file.name||'clipboard.png',mime:file.type,sourcePath:null,data:btoa(binary)});
 }
 return images;
}

export function installReferencePaste({onUI,panel,readImages,importImages,captureTarget=()=>null,blocked=()=>false,onError,nativePaste=false,withOperation=run=>run()}){
 let hovered=null,pasting=false;
 const overReference=event=>hovered&&hovered===panel()&&!hovered.hidden&&hovered.ownerDocument===event.target.ownerDocument&&!isTextTarget(event.target)&&!blocked();
 async function paste(read){
  pasting=true;
  try{await withOperation(async()=>{const target=captureTarget(),images=await read();if(images.length)await importImages(images,target);});}
  catch(error){onError(error);}
  finally{pasting=false;}
 }
 onUI('pointerover',event=>{hovered=event.target.closest?.('#reference-panel')||null;});
 onUI('pointerout',event=>{if(hovered?.contains(event.target)&&!hovered.contains(event.relatedTarget))hovered=null;});
 onUI('pointerleave',()=>{hovered=null;});
 onUI('keydown',event=>{
  if(!overReference(event)||event.isComposing||event.keyCode===229
    ||!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||event.key.toLowerCase()!=='v')return;
  event.stopImmediatePropagation();
  if(!nativePaste||event.repeat||pasting)event.preventDefault();
  if(nativePaste||event.repeat||pasting)return;
  void paste(readImages);
 },true);
 if(nativePaste)onUI('paste',event=>{
  if(!overReference(event)||pasting)return;
  const files=Array.from(event.clipboardData?.files||[]).filter(file=>file.type.startsWith('image/'));
  if(!files.length)return;
  event.preventDefault();
  void paste(()=>readPastedImages(files));
 },true);
}
