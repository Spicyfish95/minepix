export async function loadRaster(base64,mime,decodePng=globalThis.window?.desktop?.decodePng){
 if(mime==='image/png'&&decodePng){
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
  return decodePng(bytes);
 }
 const image=new Image();
 image.src='data:'+mime+';base64,'+base64;
 await image.decode();
 const canvas=document.createElement('canvas');
 canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 ctx.drawImage(image,0,0);
 return ctx.getImageData(0,0,canvas.width,canvas.height);
}

export function showRaster(canvas,{width,height,data}){
 canvas.width=width;canvas.height=height;
 canvas.getContext('2d').putImageData(new ImageData(data,width,height),0,0);
 return canvas;
}

export function resizeRaster(source,width,height){
 if(width===source.width&&height===source.height)return source;
 const data=new Uint8ClampedArray(width*height*4);
 blitRaster({width,height,data},source,{x:0,y:0,w:source.width,h:source.height},{x:0,y:0,w:width,h:height});
 return {width,height,data};
}

export function blitRaster(target,source,from,to){
 const sourceStride=source.width*4,targetStride=target.width*4;
 if(from.w===to.w&&from.h===to.h){
  for(let y=0;y<to.h;y++){
   const start=(from.y+y)*sourceStride+from.x*4;
   target.data.set(source.data.subarray(start,start+from.w*4),(to.y+y)*targetStride+to.x*4);
  }
  return;
 }
 const columns=new Uint32Array(to.w);
 for(let x=0;x<to.w;x++)columns[x]=(from.x+Math.floor((2*x+1)*from.w/(2*to.w)))*4;
 for(let y=0;y<to.h;y++){
  const row=(from.y+Math.floor((2*y+1)*from.h/(2*to.h)))*sourceStride;
  let dst=(to.y+y)*targetStride+to.x*4;
  for(const column of columns){
   const src=row+column;
   target.data[dst++]=source.data[src];
   target.data[dst++]=source.data[src+1];
   target.data[dst++]=source.data[src+2];
   target.data[dst++]=source.data[src+3];
  }
 }
}
