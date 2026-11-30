import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cpLinesFromPattern, createCpEditState, composeCpSvg, validateLineSet } from '../webdemo/playground_cp_edit.js';
const payload = JSON.parse(readFileSync(new URL('../webdemo/data/kirigami_zero_slit_popup.json', import.meta.url)));
const pattern = { nodes: payload.nodes, edges: payload.edges };
const before = JSON.stringify(pattern);
const lines = cpLinesFromPattern(pattern);
const key = l => [[l.x1,l.y1],[l.x2,l.y2]].map(p=>p.join(',')).sort().join('|');
const groups = Map.groupBy(lines, key);
const pairs = [...groups.values()].filter(rows=>rows.length>1);
assert.equal(pairs.length,16,'four slits per sheet, each with two coincident half-edges');
for (const pair of pairs) {
  assert.equal(pair.length,2);
  assert.ok(pair.every(l=>l.role==='boundary' && l.assignment==='B'));
  assert.notDeepEqual([...pair[0].vertexIds].sort(),[...pair[1].vertexIds].sort());
}
assert.equal(JSON.stringify(pattern),before,'CP read must not merge material vertices');
assert.equal(createCpEditState(pattern).lines.length,lines.length);
assert.throws(()=>composeCpSvg(lines), e=>e.code==='CP_EDIT_DUPLICATE',
  'coordinate-only SVG compiler must not silently heal imported slits');
assert.throws(()=>validateLineSet(lines), e=>e.code==='CP_EDIT_DUPLICATE');
const a=pairs[0][0], b=pairs[0][1];
for (const invalid of [
  [{...a,role:'crease',assignment:'M'},b],
  [a,{...b,vertexIds:a.vertexIds.slice()}],
  [a,{...b,added:true}],
  [a,{...b,id:a.id}],
]) assert.throws(()=>validateLineSet(invalid,{allowImportedCutLips:true}),e=>e.code==='CP_EDIT_DUPLICATE');
assert.throws(()=>validateLineSet([
  {...a,x1:0,y1:0,x2:2,y2:0}, {...b,x1:1,y1:0,x2:3,y2:0},
],{allowImportedCutLips:true}),e=>e.code==='CP_EDIT_OVERLAP');
console.log('test_cp_slit_read: PASS; 16 cut-lip pairs retained, edit/compiler guards intact');
