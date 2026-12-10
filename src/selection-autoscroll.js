/**
 * Compute per-frame viewport pan delta (in CSS pixels) when dragging near or past viewport edges.
 */
export function edgePanVelocity({clientX,clientY,rect,pan,zoom,width,height,margin=28,maxSpeed=16}){
  if(!rect||!rect.width||!rect.height)return{dx:0,dy:0};
  let dx=0,dy=0;
  if(clientX<rect.left+margin&&pan.x<0){
    const t=Math.min(2,(rect.left+margin-clientX)/margin);
    dx=Math.min(-pan.x,Math.max(1,Math.round(t*maxSpeed)));
  }else if(clientX>rect.right-margin&&pan.x+width*zoom>rect.width){
    const t=Math.min(2,(clientX-(rect.right-margin))/margin);
    const overflow=pan.x+width*zoom-rect.width;
    dx=-Math.min(overflow,Math.max(1,Math.round(t*maxSpeed)));
  }
  if(clientY<rect.top+margin&&pan.y<0){
    const t=Math.min(2,(rect.top+margin-clientY)/margin);
    dy=Math.min(-pan.y,Math.max(1,Math.round(t*maxSpeed)));
  }else if(clientY>rect.bottom-margin&&pan.y+height*zoom>rect.height){
    const t=Math.min(2,(clientY-(rect.bottom-margin))/margin);
    const overflow=pan.y+height*zoom-rect.height;
    dy=-Math.min(overflow,Math.max(1,Math.round(t*maxSpeed)));
  }
  return{dx,dy};
}
