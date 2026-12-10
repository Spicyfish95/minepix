import {selectionContains} from './model.js';
import {selectionFrom} from './selection-mask.js';

/** Check whether a canvas coordinate falls inside a floating region (respecting mask). */
export function floatingContains(region,x,y){
  return !!region&&selectionContains(region,x,y);
}

/** Return a flipped copy of a floating pixel region along the horizontal ('x') or vertical ('y') axis. */
export function flipFloatingRegion(region,axis){
  const {x,y,w,h,data,mask,indexed}=region;
  const nextData=new Array(data.length),nextMask=mask?new Uint8Array(mask.length):undefined;
  const nextIndex=indexed?new Array(indexed.data.length):null;
  for(let row=0;row<h;row++)for(let col=0;col<w;col++){
    const srcRow=axis==='y'?h-1-row:row,srcCol=axis==='x'?w-1-col:col;
    const dst=row*w+col,src=srcRow*w+srcCol;
    nextData[dst]=data[src];
    if(nextMask)nextMask[dst]=mask[src];
    if(nextIndex)nextIndex[dst]=indexed.data[src];
  }
  return{x,y,w,h,data:nextData,...(nextMask?{mask:nextMask}:{}),...(indexed?{indexed:{...indexed,data:nextIndex}}:{})};
}

/** Compute the canvas-clipped selection mask matching a floating region's visible pixels. */
export function selectionForRegion(doc,region){
  return selectionFrom(doc,(x,y)=>selectionContains(region,x,y));
}

/** Check whether an inclusive pixel rectangle [a, b] intersects the active canvas (or tiled area). */
export function selectionRectIntersectsCanvas(doc,a,b,tiledMode='none'){
  const minX=Math.min(a.x,b.x),maxX=Math.max(a.x,b.x);
  const minY=Math.min(a.y,b.y),maxY=Math.max(a.y,b.y);
  const horizontal=tiledMode==='x'||tiledMode==='both',vertical=tiledMode==='y'||tiledMode==='both';
  const left=horizontal?-doc.width:0,right=(horizontal?doc.width*2:doc.width)-1;
  const top=vertical?-doc.height:0,bottom=(vertical?doc.height*2:doc.height)-1;
  return maxX>=left&&minX<=right&&maxY>=top&&minY<=bottom;
}

/** Compute arrow-key step delta, stepping by one grid cell when Shift is held. */
export function gridStepForDirection(grid,direction,shift=false){
  const stepX=shift?grid.w:1,stepY=shift?grid.h:1;
  return{left:[-stepX,0],right:[stepX,0],up:[0,-stepY],down:[0,stepY]}[direction];
}
