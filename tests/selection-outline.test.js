import test from 'node:test';
import assert from 'node:assert/strict';
import {createSelectionOutlineCache} from '../src/selection-outline.js';

function makePath(){
 return{
  segments:[],
  moveTo(x,y){this.start=[x,y];},
  lineTo(x,y){this.segments.push([...this.start,x,y]);}
 };
}

test('a dense mask draws four merged edges and scrolling clips without adding edges',()=>{
 const outline=createSelectionOutlineCache(makePath);
 const selection={x:10,y:20,w:1024,h:1024,mask:new Uint8Array(1024*1024).fill(1)};
 const path=outline(selection,0,0,1024,1024);
 assert.deepEqual(path.segments,[[0,0,1024,0],[0,1024,1024,1024],[0,0,0,1024],[1024,0,1024,1024]]);
 assert.equal(outline({...selection,x:11},0,0,1024,1024),path);
 assert.deepEqual(outline(selection,10,20,50,60).segments,[]);
 assert.deepEqual(outline(selection,10,0,50,60).segments,[[10,0,50,0]]);
 assert.equal(outline(selection,1030,0,1024,1024),null);
});

test('the cached path contains hole edges and a replacement mask recomputes the path',()=>{
 const outline=createSelectionOutlineCache(makePath);
 const selection={w:3,h:3,mask:Uint8Array.of(1,1,1,1,0,1,1,1,1)};
 const path=outline(selection,0,0,3,3);
 assert.deepEqual(path.segments,[
  [0,0,3,0],[1,1,2,1],[1,2,2,2],[0,3,3,3],
  [0,0,0,3],[1,1,1,2],[2,1,2,2],[3,0,3,3]
 ]);
 assert.equal(outline(selection,0,0,3,3),path);
 assert.deepEqual(outline({...selection,mask:new Uint8Array(9)},0,0,3,3).segments,[]);
});
