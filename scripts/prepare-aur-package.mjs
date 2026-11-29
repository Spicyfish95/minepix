import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

const [output,reportPath,debPath]=process.argv.slice(2);
assert.ok(output&&reportPath&&debPath,'Usage: prepare-aur-package.mjs <output-dir> <validation-linux.json> <deb>');
const read=filename=>readFile(new URL(filename,import.meta.url),'utf8');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const report=JSON.parse(await readFile(reportPath,'utf8'));
const version=report.version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const assetName=`MinePix_${version}_amd64.deb`;
assert.equal(report.ok,true);
assert.equal(report.deb.assetName,assetName);
assert.equal(path.basename(debPath),assetName);
assert.equal(report.deb.url,`https://github.com/Spicyfish95/minepix/releases/download/minepix-v${version}/${assetName}`);
const deb=await readFile(debPath);
assert.equal(deb.toString('ascii',0,8),'!<arch>\n');
assert.equal(deb.length,report.deb.bytes);
const debHash=sha256(deb);
assert.equal(debHash,report.deb.sha256);
const licenseHash=sha256(await read('../LICENSE'));

const recipe=await read('../packaging/aur/PKGBUILD');
const info=await read('../packaging/aur/.SRCINFO');
const recipeVersion=recipe.match(/^pkgver=(\d+\.\d+\.\d+)$/m)[1];
const recipeHashes=recipe.match(/^sha256sums=\('([a-f0-9]{64})'\n\s+'([a-f0-9]{64})'\)$/m);
const hashes=[debHash,licenseHash];
assert.deepEqual([...info.matchAll(/^\tsha256sums = ([a-f0-9]{64})$/gm)].map(match=>match[1]),recipeHashes.slice(1));
assert.ok(info.includes(`\tpkgver = ${recipeVersion}\n`));

await mkdir(output,{recursive:true});
await Promise.all([
 writeFile(path.join(output,'PKGBUILD'),recipe.replace(`pkgver=${recipeVersion}\n`,`pkgver=${version}\n`)
  .replace(recipeHashes[0],`sha256sums=('${debHash}'\n            '${licenseHash}')`)),
 writeFile(path.join(output,'.SRCINFO'),info.replaceAll(recipeVersion,version)
  .replace(/^\tsha256sums = [a-f0-9]{64}$/gm,()=>`\tsha256sums = ${hashes.shift()}`)),
]);
console.log(`Prepared minepix-bin ${version} in ${output}`);
