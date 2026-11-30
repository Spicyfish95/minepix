import test from 'node:test';
import assert from 'node:assert/strict';
import {createDocument,addFrame,colorValue} from '../src/model.js';
import {atlasBounds,cropAtlasPixels,atlasMetadata,blitAtlasFrame} from '../src/formats/atlas.js';
import {sheetManifestPlan} from '../src/formats/sheet-manifest.js';
test('图集与清单接受超旧像素预算的尺寸，仍校验边长及矩形',()=>{
 const doc=createDocument(1,1);doc.width=8192;doc.height=4097;
 const metadata=atlasMetadata(doc,[0]);assert.deepEqual(metadata.size,{w:8192,h:4097});
 const plan=sheetManifestPlan(metadata);assert.deepEqual([plan.width,plan.height],[8192,4097]);
 assert.throws(()=>sheetManifestPlan({...metadata,size:{w:16385,h:4097}}),/16384/);
 assert.throws(()=>sheetManifestPlan({...metadata,size:{w:8191,h:4097}}),/矩形/);
});
function fixture(){const d=createDocument(6,4,'atlas');d.frames[0].cels[0][8]=colorValue('#ff0000');d.frames[0].cels[0][15]=colorValue('#ff000080');addFrame(d,0);d.frames[1].cels[0][18]=colorValue('#0000ff');addFrame(d,1);return d;}
test('裁边只参考非零 Alpha 并记录原始偏移，空帧使用透明占位',()=>{const m=atlasMetadata(fixture(),[0,1,2],{trim:true,pack:true,scale:2,extrude:1});assert.deepEqual(m.frames[0].spriteSourceSize,{x:4,y:2,w:4,h:4});assert.deepEqual(m.frames[0].sourceSize,{w:12,h:8});assert.equal(m.frames[2].empty,true);assert.equal(m.extrude,2);assert.equal(sheetManifestPlan(m).width,12);});
test('打包矩形含挤出区域不重叠且保持元数据帧序',()=>{const m=atlasMetadata(fixture(),[0,1,2],{trim:true,pack:true,extrude:1,gapX:1,gapY:1});for(let i=0;i<m.frames.length;i++)for(let j=i+1;j<m.frames.length;j++){const a=m.frames[i].frame,b=m.frames[j].frame;assert.ok(a.x+a.w+1<=b.x-1||b.x+b.w+1<=a.x-1||a.y+a.h+1<=b.y-1||b.y+b.h+1<=a.y-1);}assert.deepEqual(m.frames.map(f=>f.sourceIndex),[0,1,2]);});
test('无裁边网格与原布局一致，紧密裁边减少空间',()=>{const d=fixture(),grid=atlasMetadata(d,[0,1,2],{columns:3});assert.deepEqual(grid.size,{w:18,h:4});assert.deepEqual(grid.frames[1].frame,{x:6,y:0,w:6,h:4});const packed=atlasMetadata(d,[0,1,2],{trim:true,pack:true});assert.ok(packed.size.w*packed.size.h<72);});
test('恢复裁边帧校验偏移、尺寸与旋转',()=>{const m=atlasMetadata(fixture(),[0],{trim:true});m.frames[0].spriteSourceSize.x=99;assert.throws(()=>sheetManifestPlan(m),/偏移/);assert.throws(()=>atlasMetadata(fixture(),[0],{extrude:17}));});

test('cached cropped pixels keep source offsets and produce identical atlas metadata',()=>{
 const doc=fixture(),rgba=new Uint8ClampedArray(6*4*4);
 rgba.set([255,0,0,255],(6+2)*4);rgba.set([0,255,0,128],(12+3)*4);
 const bounds=atlasBounds(rgba,6,4);
 assert.deepEqual(bounds,{x:2,y:1,w:2,h:2,empty:false});
 assert.deepEqual([...cropAtlasPixels(rgba,6,bounds)],[255,0,0,255,0,0,0,0,0,0,0,0,0,255,0,128]);
 const options={trim:true,pack:true,scale:2,extrude:1};
 const actual=atlasMetadata(doc,[0],options);
 assert.deepEqual(atlasMetadata(doc,[0],options,[bounds]),actual);
});

test('scaled trimmed atlas and extrusion preserve RGBA samples',()=>{
 const doc=createDocument(4,3),source={width:4,height:3,data:new Uint8ClampedArray(48)};
 const first=[123,45,67,1],second=[11,217,125,17];
 source.data.set(first,5*4);source.data.set(second,6*4);
 const metadata=atlasMetadata(doc,[0],{trim:true,scale:2,extrude:1},[atlasBounds(source.data,4,3)]);
 const target={width:metadata.size.w,height:metadata.size.h,data:new Uint8ClampedArray(metadata.size.w*metadata.size.h*4)};
 blitAtlasFrame(target,source,metadata.frames[0],2,metadata.extrude);
 const row=[...first,...first,...first,...first,...second,...second,...second,...second];
 assert.deepEqual([...target.data],Array.from({length:6},()=>row).flat());
});
