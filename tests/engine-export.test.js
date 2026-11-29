import test from 'node:test';
import assert from 'node:assert/strict';
import {safeExportBase,engineAnimations,phaserAtlas,phaserAnimations,godotSpriteFrames,engineFiles} from '../src/formats/engine-export.js';
const metadata=()=>({app:'pixel-studio',image:'sprite.png',size:{w:8,h:4},frames:[{frame:{x:1,y:1,w:2,h:2},trimmed:true,sourceSize:{w:4,h:4},spriteSourceSize:{x:1,y:1,w:2,h:2},duration:100},{frame:{x:4,y:1,w:1,h:1},trimmed:true,sourceSize:{w:4,h:4},spriteSourceSize:{x:2,y:2,w:1,h:1},duration:60},{frame:{x:6,y:1,w:1,h:1},trimmed:true,sourceSize:{w:4,h:4},spriteSourceSize:{x:0,y:0,w:1,h:1},duration:80}],tags:[{name:'walk',from:0,to:2,direction:'reverse'},{name:'bounce',from:0,to:2,direction:'pingpong'}]});
test('Phaser JSONHash 原始尺寸、裁边偏移和稳定帧名',()=>{const m=phaserAtlas(metadata());assert.deepEqual(Object.keys(m.frames),['frame-0000','frame-0001','frame-0002']);assert.equal(m.meta.image,'sprite.png');assert.deepEqual(m.frames['frame-0000'].spriteSourceSize,{x:1,y:1,w:2,h:2});});
test('标签方向展开、同名消歧和 Phaser 可变时长',()=>{const m=metadata();assert.deepEqual(engineAnimations(m).map(a=>a.indices),[[0,1,2],[2,1,0],[0,1,2,1]]);const anim=phaserAnimations(m,'sprite');assert.equal(anim.anims[1].frames[0].frame,'frame-0002');for(const [index,f]of anim.anims[0].frames.entries())assert.ok(Math.abs(1000/anim.anims[0].frameRate+f.duration-m.frames[index].duration)<1e-9);m.tags[0].name='all';assert.equal(engineAnimations(m)[1].name,'all-2');});
test('Godot SpriteFrames 包含 AtlasTexture、margin 和毫秒换算',()=>{const text=godotSpriteFrames(metadata());assert.match(text,/type="SpriteFrames"/);assert.match(text,/region = Rect2\(1, 1, 2, 2\)/);assert.match(text,/margin = Rect2\(1, 1, 2, 2\)/);assert.match(text,/"duration": 0.6/);assert.match(text,/"name": &"walk"/);});
test('引擎文件附带原生元数据，未知格式拒绝',()=>{assert.deepEqual(Object.keys(engineFiles(metadata(),'sprite','godot')),['sprite.pixpix.json','sprite.tres']);assert.equal(Object.keys(engineFiles(metadata(),'sprite','phaser')).length,3);assert.throws(()=>engineFiles(metadata(),'sprite','unknown'));});

test('desktop atlas names use the same UTF-8 budget as the backend',()=>{
 assert.equal(safeExportBase('画'.repeat(90)),'画'.repeat(74));
 assert.equal(safeExportBase('🎨'.repeat(90)),'🎨'.repeat(56));
 assert.equal(safeExportBase('a<:b. '),'a__b');
});
