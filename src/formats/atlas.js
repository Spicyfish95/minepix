import {scaleSlices,remapSliceFrames} from '../slices.js';
import {composite} from '../model.js';
import {remapTags} from '../timeline-commands.js';
import {blitRaster} from '../raster-pixels.js';
export function atlasBounds(rgba,width,height){
  let left=width,top=height,right=-1,bottom=-1;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(rgba[(y*width+x)*4+3]){
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=y;
  }
  return right<0?{x:0,y:0,w:1,h:1,empty:true}:{x:left,y:top,w:right-left+1,h:bottom-top+1,empty:false};
}

export function cropAtlasPixels(rgba,stride,{x,y,w,h}){
  if(x===0&&y===0&&w===stride&&rgba.length===w*h*4)return rgba;
  const cropped=new Uint8ClampedArray(w*h*4);
  for(let row=0;row<h;row++){
    const start=((y+row)*stride+x)*4;
    cropped.set(rgba.subarray(start,start+w*4),row*w*4);
  }
  return cropped;
}

export function atlasMetadata(doc,indices,{columns=8,scale=1,margin=0,gapX=0,gapY=0,order='rows',trim=false,pack=false,extrude=0}={},bounds){
  if(![columns,scale,margin,gapX,gapY,extrude].every(Number.isInteger)||columns<1||columns>256||scale<1||scale>8||[margin,gapX,gapY].some(v=>v<0||v>512)||extrude<0||extrude>16)throw new Error('图集参数无效');
  const items=indices.map((sourceIndex,index)=>{
    const {x,y,w,h,empty}=trim?(bounds?.[index]??atlasBounds(composite(doc,sourceIndex),doc.width,doc.height)):
      {x:0,y:0,w:doc.width,h:doc.height,empty:false};
    return{index,sourceIndex,duration:doc.frames[sourceIndex].duration,source:{x,y,w,h},empty,aw:w+2*extrude,ah:h+2*extrude};});
  let width,height;
  if(pack){const target=Math.max(...items.map(i=>i.aw),Math.ceil(Math.sqrt(items.reduce((sum,i)=>sum+(i.aw+gapX)*(i.ah+gapY),0)))),shelves=[];let bottom=margin;
    for(const item of [...items].sort((a,b)=>b.ah-a.ah||b.aw-a.aw||a.index-b.index)){let shelf=shelves.find(s=>item.ah<=s.h&&s.next+item.aw<=margin+target);if(!shelf){shelf={y:bottom,h:item.ah,next:margin};shelves.push(shelf);bottom+=item.ah+gapY;}item.x=shelf.next+extrude;item.y=shelf.y+extrude;shelf.next+=item.aw+gapX;}
    width=Math.max(...items.map(i=>i.x+i.source.w+extrude))+margin;height=Math.max(...items.map(i=>i.y+i.source.h+extrude))+margin;
  }else{columns=Math.min(columns,items.length);const rows=Math.ceil(items.length/columns),cw=Array(columns).fill(0),rh=Array(rows).fill(0);items.forEach((item,i)=>{item.col=order==='columns'?Math.floor(i/rows):i%columns;item.row=order==='columns'?i%rows:Math.floor(i/columns);cw[item.col]=Math.max(cw[item.col],item.aw);rh[item.row]=Math.max(rh[item.row],item.ah);});for(const item of items){item.x=margin+cw.slice(0,item.col).reduce((a,b)=>a+b,0)+item.col*gapX+extrude;item.y=margin+rh.slice(0,item.row).reduce((a,b)=>a+b,0)+item.row*gapY+extrude;}width=2*margin+cw.reduce((a,b)=>a+b,0)+(columns-1)*gapX;height=2*margin+rh.reduce((a,b)=>a+b,0)+(rows-1)*gapY;}
  width*=scale;height*=scale;if(width>16384||height>16384)throw new Error('导出图像过大，请调整图集参数');
  return{app:'pixel-studio',slices:scaleSlices(remapSliceFrames(doc.slices,indices),scale),image:doc.name+'-sheet.png',size:{w:width,h:height},tags:remapTags(doc.tags,indices),frames:items.map(item=>({index:item.index,sourceIndex:item.sourceIndex,duration:item.duration,frame:{x:item.x*scale,y:item.y*scale,w:item.source.w*scale,h:item.source.h*scale},trimmed:trim,empty:item.empty,sourceSize:{w:doc.width*scale,h:doc.height*scale},spriteSourceSize:{x:item.source.x*scale,y:item.source.y*scale,w:item.source.w*scale,h:item.source.h*scale}})),extrude:extrude*scale,packed:pack};
}
export function blitAtlasFrame(target,source,item,scale,extrude,cropped=false){
  const r=item.frame,s=item.spriteSourceSize;if(item.empty)return;const sx=cropped?0:s.x/scale,sy=cropped?0:s.y/scale,sw=s.w/scale,sh=s.h/scale;
  blitRaster(target,source,{x:sx,y:sy,w:sw,h:sh},r);
  if(!extrude)return;
  for(const dx of [-1,0,1])for(const dy of [-1,0,1]){
   if(!dx&&!dy)continue;
   blitRaster(target,source,
    {x:dx>0?sx+sw-1:sx,y:dy>0?sy+sh-1:sy,w:dx?1:sw,h:dy?1:sh},
    {x:dx<0?r.x-extrude:dx>0?r.x+r.w:r.x,y:dy<0?r.y-extrude:dy>0?r.y+r.h:r.y,w:dx?extrude:r.w,h:dy?extrude:r.h});
  }
}
