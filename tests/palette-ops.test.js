import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hsl,fromHsl,colorLuma,normalizeColor} from '../src/colors.js';
import {
  sortPaletteEntries,
  reversePaletteEntries,
  gradientPaletteEntries,
  dropPaletteEntries,
  resizePaletteEntries,
  pastePaletteEntries,
  paletteOutlineEdgeHit,
  spectrumColorAt,
  spectrumCoordsFor,
  wheelHitAt
} from '../src/palette-ops.js';

test('HSL conversion roundtrips primaries, neutrals and preserves alpha',()=>{
  assert.deepEqual(hsl('#ff0000'),{h:0,s:100,l:50});
  assert.deepEqual(hsl('#00ff00'),{h:120,s:100,l:50});
  assert.deepEqual(hsl('#808080'),{h:0,s:0,l:50});
  assert.equal(fromHsl({h:240,s:100,l:50,a:128}),'#0000ff80');
  assert.equal(fromHsl({h:120,s:50,l:25}),normalizeColor('#206020'));
  assert.ok(colorLuma('#00ff00')>colorLuma('#ff0000'));
  assert.ok(colorLuma('#ff0000')>colorLuma('#0000ff'));
});

test('sortPaletteEntries sorts full palette when <=1 selected and only subset when >1 selected',()=>{
  const pal=['#0000ff','#ff0000','#00ff00','#808080'];
  const full=sortPaletteEntries(pal,[],'hue',true);
  assert.equal(full.changed,true);
  // red(h=0), gray(h=0,s=0), green(h=120), blue(h=240) -> primary hue puts red & gray first, green, blue
  assert.equal(full.colors.at(-1),'#0000ff');
  assert.deepEqual(full.origins.slice().sort((a,b)=>a-b),[0,1,2,3]);

  // Descending luma only on indices [1, 2, 3], leaving index 0 untouched
  const sub=sortPaletteEntries(pal,[1,2,3],'luma',false);
  assert.equal(sub.colors[0],'#0000ff');
  assert.equal(sub.origins[0],0);
  assert.equal(sub.colors[1],'#00ff00'); // highest luma among sub
  assert.equal(sub.colors[3],'#ff0000'); // lowest luma among red/gray/green? check: 0.2126*255=54.2 vs 0.9999*128=128
});

test('sortPaletteEntries handles all channel keys',()=>{
  const pal=['#ff000080','#00ff00ff','#0000ff40'];
  const byAlpha=sortPaletteEntries(pal,[],'alpha',true);
  assert.deepEqual(byAlpha.colors,['#0000ff40','#ff000080','#00ff00ff']);
  const byRedDesc=sortPaletteEntries(pal,[],'red',false);
  assert.equal(byRedDesc.colors[0],'#ff000080');
  const byBlueDesc=sortPaletteEntries(pal,[],'blue',false);
  assert.equal(byBlueDesc.colors[0],'#0000ff40');
});

test('reversePaletteEntries reverses full palette or in-place selected subset',()=>{
  const pal=['#110000','#220000','#330000','#440000','#550000'];
  const full=reversePaletteEntries(pal,[2]);
  assert.deepEqual(full.colors,['#550000','#440000','#330000','#220000','#110000']);
  assert.deepEqual(full.origins,[4,3,2,1,0]);

  const sub=reversePaletteEntries(pal,[1,3]);
  assert.deepEqual(sub.colors,['#110000','#440000','#330000','#220000','#550000']);
  assert.deepEqual(sub.origins,[0,3,2,1,4]);
});

test('gradientPaletteEntries supports linear RGB and shortest-arc HSV hue gradients',()=>{
  const base=['#000000','#111111','#222222','#333333','#ffffff'];
  const linear=gradientPaletteEntries(base,[0,1,2,3,4],'linear');
  assert.equal(linear.changed,true);
  assert.equal(linear.colors[2],'#808080');
  assert.deepEqual(linear.origins,[0,1,2,3,4]);

  const huePal=['#ff0000','#000000','#0000ff'];
  const hue=gradientPaletteEntries(huePal,[0,1,2],'hue');
  assert.equal(hue.colors[1],'#ff00ff'); // shortest arc 0 -> 240 goes via 300 (magenta), not green

  const nonContig=gradientPaletteEntries(base,[0,2,4],'linear');
  assert.equal(nonContig.changed,false);
  assert.ok(nonContig.error);
});

test('dropPaletteEntries supports move and Ctrl-copy with origins and selection updates',()=>{
  const pal=['#aa0000','#bb0000','#cc0000','#dd0000'];
  const moved=dropPaletteEntries(pal,new Set([0,1]),4,{copy:false});
  assert.deepEqual(moved.colors,['#cc0000','#dd0000','#aa0000','#bb0000']);
  assert.deepEqual(moved.origins,[2,3,0,1]);
  assert.deepEqual(moved.selection,[2,3]);

  const copied=dropPaletteEntries(pal,new Set([0,2]),1,{copy:true});
  assert.deepEqual(copied.colors,['#aa0000','#aa0000','#cc0000','#bb0000','#cc0000','#dd0000']);
  assert.deepEqual(copied.origins,[0,null,null,1,2,3]);
  assert.deepEqual(copied.selection,[1,2]);
});

test('resizePaletteEntries grows with black, shrinks, and protects indexed transparent slot',()=>{
  const grown=resizePaletteEntries(['#ff0000','#00ff00'],4);
  assert.deepEqual(grown.colors,['#ff0000','#00ff00','#000000','#000000']);
  assert.deepEqual(grown.origins,[0,1,null,null]);

  const shrunk=resizePaletteEntries(['#ff0000','#00ff00','#0000ff','#ffffff'],1,{transparentIndex:2});
  assert.deepEqual(shrunk.colors,['#ff0000','#00ff00','#0000ff']);
  assert.deepEqual(shrunk.origins,[0,1,2]);
});

test('pastePaletteEntries overwrites selected picks and extends past palette end',()=>{
  const pal=['#111111','#222222','#333333'];
  const pasted=pastePaletteEntries(pal,[1],['#ff0000','#00ff00','#0000ff']);
  assert.deepEqual(pasted.colors,['#111111','#ff0000','#00ff00','#0000ff']);
  assert.deepEqual(pasted.origins,[0,1,2,null]);
  assert.deepEqual(pasted.selection,[1,2,3]);

  const appended=pastePaletteEntries(pal,[],['#abcdef']);
  assert.deepEqual(appended.colors,['#111111','#222222','#333333','#abcdef']);
  assert.deepEqual(appended.origins,[0,1,2,null]);
});

test('paletteOutlineEdgeHit matches outer border only and ignores interior shared edges',()=>{
  const boxes=[
    {index:0,col:0,row:0,left:0,top:0,right:24,bottom:24},
    {index:1,col:1,row:0,left:26,top:0,right:50,bottom:24}
  ];
  const sel=new Set([0,1]);
  assert.equal(paletteOutlineEdgeHit({x:12,y:1},boxes,sel,4),true); // outer top edge
  assert.equal(paletteOutlineEdgeHit({x:1,y:12},boxes,sel,4),true); // outer left edge
  assert.equal(paletteOutlineEdgeHit({x:25,y:12},boxes,sel,4),false); // interior gap between cell 0 and cell 1
  assert.equal(paletteOutlineEdgeHit({x:12,y:12},boxes,sel,4),false); // center of cell 0
});

test('spectrum and wheel hit geometry map coordinates accurately',()=>{
  assert.equal(spectrumColorAt(0,0),'#ffffff');
  assert.equal(spectrumColorAt(0,0.5),'#ff0000');
  assert.equal(spectrumColorAt(0,1),'#000000');
  const redPt=spectrumCoordsFor('#ff0000');
  assert.ok(Math.abs(redPt.nx-0)<0.02&&Math.abs(redPt.ny-0.5)<0.02);

  assert.equal(wheelHitAt(80,0,90,0.76,0.92).zone,'ring');
  assert.equal(wheelHitAt(80,0,90,0.76,0.92).h,0);
  const sq=wheelHitAt(0,0,90,0.76,0.92);
  assert.equal(sq.zone,'square');
  assert.equal(sq.s,50);
  assert.equal(sq.v,50);
  assert.equal(wheelHitAt(95,0,90,0.76,0.92),null);
});
