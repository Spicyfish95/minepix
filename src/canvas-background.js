export const DEFAULT_CANVAS_BACKGROUND={size:8,color1:'#c7d0d7',color2:'#d8dfe4'};

export function validateCanvasBackground(value=DEFAULT_CANVAS_BACKGROUND){
  const size=Number(value.size),color1=String(value.color1||''),color2=String(value.color2||'');
  if(!Number.isInteger(size)||size<1||size>64||!/^#[0-9a-f]{6}$/i.test(color1)||!/^#[0-9a-f]{6}$/i.test(color2))throw new Error('透明背景方格需为 1–64 px，颜色需为 HEX');
  return{size,color1:color1.toLowerCase(),color2:color2.toLowerCase()};
}

export function applyCanvasBackground(element,value,zoom=1){
  const background=validateCanvasBackground(value);
  element.style.setProperty('--document-checker-a',background.color1);
  element.style.setProperty('--document-checker-b',background.color2);
  element.style.setProperty('--document-checker-size',background.size*2*zoom+'px');
}

/**
 * Draw the canvas checkerboard in physical pixel space aligned to the canvas origin
 * so each checker cell keeps invariant dimensions while panning.
 */
export function drawCanvasCheckerboard(context,{width,height,left,top,right,bottom,size,color1,color2,zoom,dpr=1},cache={}){
  context.clearRect(0,0,width,height);
  const visLeft=Math.max(0,left),visTop=Math.max(0,top);
  const visRight=Math.min(width,right),visBottom=Math.min(height,bottom);
  if(visRight<=visLeft||visBottom<=visTop)return;
  context.fillStyle=color1;
  context.fillRect(visLeft,visTop,visRight-visLeft,visBottom-visTop);
  const step=size*zoom*dpr;
  const startCol=Math.max(0,Math.floor((visLeft-left)/step)),endCol=Math.ceil((visRight-left)/step);
  const startRow=Math.max(0,Math.floor((visTop-top)/step)),endRow=Math.ceil((visBottom-top)/step);
  if(step>=1&&(endCol-startCol)*(endRow-startRow)<=4000){
    context.fillStyle=color2;
    for(let row=startRow;row<endRow;row++){
      const y0=Math.max(visTop,top+Math.round(row*step)),y1=Math.min(visBottom,top+Math.round((row+1)*step));
      if(y1<=y0)continue;
      const firstCol=startCol+((startCol+row)&1?0:1);
      for(let col=firstCol;col<endCol;col+=2){
        const x0=Math.max(visLeft,left+Math.round(col*step)),x1=Math.min(visRight,left+Math.round((col+1)*step));
        if(x1>x0)context.fillRect(x0,y0,x1-x0,y1-y0);
      }
    }
    return;
  }
  const tileStep=Math.max(1,Math.round(step));
  const tileKey=`${tileStep}:${color1}:${color2}`;
  if(cache.key!==tileKey){
    const owner=context.canvas?.ownerDocument||globalThis.document;
    const tile=owner?.createElement('canvas');
    if(!tile)return;
    tile.width=tileStep*2;tile.height=tileStep*2;
    const tctx=tile.getContext('2d');
    tctx.fillStyle=color1;tctx.fillRect(0,0,tile.width,tile.height);
    tctx.fillStyle=color2;tctx.fillRect(tileStep,0,tileStep,tileStep);tctx.fillRect(0,tileStep,tileStep,tileStep);
    cache.key=tileKey;cache.pattern=context.createPattern(tile,'repeat');
  }
  if(!cache.pattern)return;
  context.save();
  context.translate(left,top);
  context.fillStyle=cache.pattern;
  context.fillRect(visLeft-left,visTop-top,visRight-visLeft,visBottom-visTop);
  context.restore();
}
