function traceOutline(path,mask,width,height,left,top,right,bottom){
 for(let y=top;y<=bottom;y++){
  let start=-1;
  for(let x=left;x<=right;x++){
   const above=x<right&&y>0&&mask[(y-1)*width+x];
   const below=x<right&&y<height&&mask[y*width+x];
   if(above?!below&&y>top:below&&y<bottom){
    if(start<0)start=x;
   }else if(start>=0){
    path.moveTo(start,y);path.lineTo(x,y);start=-1;
   }
  }
 }
 for(let x=left;x<=right;x++){
  let start=-1;
  for(let y=top;y<=bottom;y++){
   const before=y<bottom&&x>0&&mask[y*width+x-1];
   const after=y<bottom&&x<width&&mask[y*width+x];
   if(before?!after&&x>left:after&&x<right){
    if(start<0)start=y;
   }else if(start>=0){
    path.moveTo(x,start);path.lineTo(x,y);start=-1;
   }
  }
 }
}

export function createSelectionOutlineCache(createPath=()=>new Path2D()){
 const masks=new WeakMap();
 return ({mask,w,h},left,top,right,bottom)=>{
  if(left>=right||top>=bottom)return null;
  let views=masks.get(mask);
  if(!views){views=new Map();masks.set(mask,views);}
  const key=[w,h,left,top,right,bottom].join(':');
  let path=views.get(key);
  if(!path){
   path=createPath();
   traceOutline(path,mask,w,h,left,top,right,bottom);
   // Keep at most one viewport per copy in the 3×3 tiled preview.
   if(views.size===9)views.delete(views.keys().next().value);
   views.set(key,path);
  }
  return path;
 };
}
