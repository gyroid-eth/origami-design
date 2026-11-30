// R2-A gate test: adaptive-critical damping (dynamics.mjs relax). Consolidates the parent's
// 6-point gate into a re-runnable green test. Exits 0 (all green) / 1 (any fail).
//
// What is asserted (役割分離 per reviewer H2):
//  Miura (single-basin) — establishes "the adaptive lever reaches the SAME minimum, faster, and
//  deterministically"; this is NOT a basin-safety proof (the Miura corpus is single-basin):
//    1. adaptive branchId == viscous-baseline branchId (same minimum reached)
//    2. adaptive is TRULY settled (post-stop neutral relax does not drift the residual past tol)
//    3. adaptive iters << viscous-baseline iters at equal true-settle (the R2 speedup)
//    4. adaptive run twice => bit-identical positions (determinism contract preserved)
//    5. the true-settled gate is live: with settleGradRms set, gradRms@stop <= settleGradRms
//  Kresling snap (REAL 2-basin) — establishes basin-safety + the "snap untouched" guarantee:
//    6. non-vacuous: the basin discriminator switches deployed<->folded across the push threshold
//    7. snap-leak guard: the momentum-driven snap basin IS damping-sensitive (a strong over-damper
//       reverts a momentum snap that viscous completes) => an over-damper (L1) on the snap path
//       would corrupt the basin => L1 must stay off snap (it is opt-in; default/production = viscous).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { modelFromFold, modelFromCanonical, solve, components, signedDihedral } from "../webdemo/solver.js";
import { makeMiuraSheet } from "../webdemo/sheetgen.js";
import { relax, branchId } from "../webdemo/dynamics.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEG = Math.PI / 180;
let failures = 0;
function check(name, cond, detail = "") { const ok = !!cond; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); if (!ok) failures += 1; }

// ---- 6x6 Miura build (same helpers as converge.mjs / l1_derisk.mjs) ----
function classifySheetHinges(model){const p0=model.positions0;let maxDy=0;for(const h of model.hinges){if(h.kind==="facet_bend")continue;maxDy=Math.max(maxDy,Math.abs(p0[3*h.edge[0]+1]-p0[3*h.edge[1]+1]));}const t=Math.max(1e-6,maxDy*0.5);return model.hinges.map((h)=>{if(h.kind==="facet_bend")return"facet";const dy=Math.abs(p0[3*h.edge[0]+1]-p0[3*h.edge[1]+1]);return dy<t?"axial":"zigzag";});}
function fkGenModel(model,fam,p,full){return{...model,hinges:model.hinges.map((h,i)=>{const f=fam[i];if(f==="axial"){const s=Math.sign(h.restAngle||1);return{...h,restAngle:s*Math.abs(full)*p,stiffness:50};}if(f==="zigzag")return{...h,restAngle:0,stiffness:0.05};return{...h,restAngle:0,stiffness:5};})};}
function generateFkFold(model,fam,full,steps=30){let pos=new Float64Array(model.positions0);for(let s=1;s<=steps;s+=1){const p=s/steps;const r=solve(fkGenModel(model,fam,p,full),{initialPositions:pos,fixedDofs:[0,1,2],maxIterations:s===steps?300:120,tolerance:1e-11,stepSize:0.1});pos=new Float64Array(r.positions);}return pos;}
function consistent(model,coords){return{...model,positions0:new Float64Array(model.positions0),bars:model.bars.map((b)=>({...b})),hinges:model.hinges.map((h)=>({...h,edge:h.edge.slice(),faceA:h.faceA.slice(),faceB:h.faceB.slice(),restAngle:signedDihedral(coords,h.faceA,h.faceB,h.edge)}))};}
function buildMiura(rows,cols,full=120){const sheet=makeMiuraSheet({rows,cols,a:20,b:30,angleDeg:60,restAngleDeg:1.0});const flat=modelFromFold(sheet,{axialStiffness:30,creaseStiffness:0.8,facetStiffness:0.8});const fam=classifySheetHinges(flat);let coords=generateFkFold(flat,fam,full*DEG);let model=consistent(flat,coords);for(let k=0;k<16;k+=1){const c=components(model,coords);if(c.axial+c.crease+c.facet_bend<3e-4)break;const r=solve(model,{initialPositions:coords,fixedDofs:[0,1,2],maxIterations:2000,tolerance:1e-12,stepSize:0.15});coords=new Float64Array(r.positions);model=consistent(flat,coords);}return{sheet,flat,model};}
function seedVec(sheet,model,frac){const ids=sheet.x_origami_design_vertex_ids;const o2c=model.originalToCanonical;let sh=Infinity;for(const b of model.bars)sh=Math.min(sh,b.length0);const amp=frac*sh;const v=new Float64Array(model.nodeCount*3);ids.forEach((id,orig)=>{const m=/v_r(\d+)_c(\d+)$/.exec(id);if(!m)return;const par=(Number(m[1])+Number(m[2]))%2===0?1:-1;v[3*o2c[orig]+2]=par*amp;});return v;}
function bitIdentical(a,b){ if(a.length!==b.length) return false; for(let i=0;i<a.length;i+=1) if(a[i]!==b[i]) return false; return true; }

console.log("[1] 6x6 Miura — adaptive-critical vs viscous baseline (lever correctness, NOT basin proof)");
{
  const { sheet, flat, model } = buildMiura(6,6,120);
  const flatPos = new Float64Array(flat.positions0);
  const seed = seedVec(sheet, model, 0.01);
  const base = { initialPositions:flatPos, fixedDofs:[0,1,2], seed:{ id:1, kind:"displacement", vector:seed },
    gradTol:1e-9, keTol:1e-12, residualStopDeg:0.05, residualStopEvery:200, settleGradRms:5e-5, settleKeTol:1e-9, maxIterations:300000 };
  const bl = relax(model, { ...base, damping:"viscous", viscous:0.5, dtSafety:0.5 });
  const adOpts = { damping:"adaptive-critical", criticalK:2.5, dtSafety:0.9, omegaUpdateEvery:100 };
  const ad = relax(model, { ...base, ...adOpts });
  const ad2 = relax(model, { ...base, ...adOpts });
  const blBranch = branchId(bl.positions, model), adBranch = branchId(ad.positions, model);
  // true-settled drift: neutral over-damped relax from the adaptive stop must NOT drift residual past tol.
  const drift = relax(model, { ...base, initialPositions:ad.positions, seed:{kind:"none"}, damping:"viscous",
    viscous:0.5, dtSafety:0.5, residualStopDeg:null, settleGradRms:null, maxIterations:6000, gradTol:1e-13, keTol:1e-16 });
  check("(1) adaptive branchId == viscous-baseline branchId (same minimum)", blBranch === adBranch, `branch=${adBranch.slice(0,12)}...`);
  check("(2) adaptive truly settled (post-stop drift residual <= 0.05deg)", drift.maxResidualDeg <= 0.05, `post-stop res=${drift.maxResidualDeg.toFixed(4)}deg`);
  check("(3) adaptive iters << viscous-baseline iters (true-settled speedup >= 5x)", bl.iterations / ad.iterations >= 5, `baseline=${bl.iterations} adaptive=${ad.iterations} (${(bl.iterations/ad.iterations).toFixed(1)}x)`);
  check("(4) adaptive run twice => bit-identical positions (determinism)", bitIdentical(ad.positions, ad2.positions), `iters ${ad.iterations}/${ad2.iterations}`);
  check("(5) true-settled gate live: gradRms@stop <= settleGradRms(5e-5)", ad.gradientRms <= 5e-5, `gradRms@stop=${ad.gradientRms.toExponential(2)}`);
}

console.log("[2] Kresling snap — REAL 2-basin (basin safety + 'snap untouched' guarantee)");
{
  const payload = JSON.parse(readFileSync(join(root, "webdemo/data/playground_kresling.json"), "utf8"));
  const model = modelFromCanonical(payload.model);
  const TOP = (payload.push_candidates || []).map((c) => c.node).filter((n) => Number.isInteger(n));
  const ANCHOR = []; for (let i = 0; i < model.nodeCount; i += 1) if (!TOP.includes(i) && i < TOP[0]) ANCHOR.push(i);
  const bottomDofs = []; for (const n of ANCHOR) bottomDofs.push(3*n,3*n+1,3*n+2);
  const topZDofs = TOP.map((n) => 3*n+2);
  const meanTopZ = (p) => { let s=0; for(const n of TOP) s+=p[3*n+2]; return s/TOP.length; };
  const H0 = meanTopZ(model.positions0);
  const basinOf = (p) => { const h = meanTopZ(p); if (Math.abs(h-H0)<6) return "deployed"; if (Math.abs(h-18.29)<5) return "folded"; return "mid"; };
  const pushHold = (dh) => { const s = new Float64Array(model.positions0); for (const n of TOP) s[3*n+2] = H0 - dh;
    return new Float64Array(relax(model, { initialPositions:s, fixedDofs:[...bottomDofs,...topZDofs], damping:"viscous", viscous:0.6, dtSafety:0.5, gradTol:1e-7, keTol:1e-10, maxIterations:20000 }).positions); };
  const release = (held, dampOpts, vmag=0) => { const vvec = new Float64Array(model.nodeCount*3); if (vmag) for (const n of TOP) vvec[3*n+2] = -vmag;
    return basinOf(relax(model, { initialPositions:held, fixedDofs:bottomDofs, gradTol:1e-7, keTol:1e-10, maxIterations:60000, seed: vmag?{id:1,kind:"velocity",vector:vvec}:{kind:"none"}, ...dampOpts }).positions); };
  const VISC = { damping:"viscous", viscous:0.6, dtSafety:0.5 };
  const OVERDAMP = { damping:"viscous", viscous:5.0, dtSafety:0.5 };
  const ADAPT = { damping:"adaptive-critical", criticalK:2.5, dtSafety:0.9, settleGradRms:5e-5, settleKeTol:1e-9 };

  // non-vacuity: quasi-static push threshold (deployed below, folded above).
  const belowB = release(pushHold(5), VISC), aboveB = release(pushHold(9), VISC);
  check("(6) non-vacuous 2-basin: viscous deployed(dh=5) -> folded(dh=9)", belowB === "deployed" && aboveB === "folded", `dh5=${belowB} dh9=${aboveB}`);

  // snap-leak guard: from a sub-threshold held state, inject push-through momentum. Viscous carries
  // over the barrier (folded); a strong over-damper kills the momentum (stays deployed) => the snap
  // basin is damping-sensitive => an over-damper on the snap path corrupts it.
  const held = pushHold(6); // v=0 -> deployed
  const vMom = release(held, VISC, 1.5), oMom = release(held, OVERDAMP, 1.5), aMom = release(held, ADAPT, 1.5);
  check("(7a) momentum snap: viscous reaches folded over the barrier", vMom === "folded", `viscous(vmag1.5)=${vMom}`);
  check("(7b) snap-leak guard live: over-damper reverts the momentum snap (basin IS damping-sensitive)", oMom !== "folded", `overdamp(vmag1.5)=${oMom}`);
  check("(7c) adaptive matches viscous basin in the physical snap regime (no leak here; L1 still kept off snap by opt-in)", aMom === vMom, `adaptive(vmag1.5)=${aMom} vs viscous=${vMom}`);
}

console.log(failures === 0
  ? "\nALL GREEN — adaptive-critical: lever correct+deterministic on Miura, basin-safe & snap-damping-sensitive on Kresling"
  : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
