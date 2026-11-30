import {composite} from './model.js';
import {encodeRasterImage} from './export-formats.js';
export function encodeSingleImage(document,frameIndex,format){
 if(!document.frames[frameIndex])throw new Error('保存的帧不存在');
 if(format==='ico'&&(document.width>256||document.height>256))throw new Error('ICO 图像单边不能超过 256 像素，请先缩小作品');
 const {width,height}=document;
 return encodeRasterImage({width,height,data:composite(document,frameIndex)},format==='gif'?'png':format);
}
