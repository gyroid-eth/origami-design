// gpu_engine.mjs — WebGPU f32 force-field engine (Track GPU / two-speed Fast mode).
//
// PURPOSE (WebGPU 本実装 M1). A single GPU production engine that computes the bar-and-hinge
// net force field in f32, with the CPU f64 path (solver.js / dynamics.mjs) as the Reference
// oracle. This module is ADDED ALONGSIDE the CPU solver — it never imports or mutates it.
//
// f32-SAFE DESIGN (de-risked by spike1+spike2, validated against OrigamiSimulator §8,
// [[ANALYSIS_OrigamiSimulator]]):
//   (i)  Per-step force + integration run in f32 on the GPU; the basin-fragile control
//        scalars (dt, damping gamma) are precomputed in f64 on the CPU and passed as
//        uniforms — NEVER a per-step finite-difference omega estimate in-shader (that f32
//        cancellation was the spike1 crumple culprit; OS avoids it via closed-form 2*zeta*sqrt(km)).
//   (ii) Reduction is a deterministic PER-NODE GATHER (fixed loop order, no scatter/atomic) —
//        spike2 showed reduction order perturbs the force ~1e-7 (basin-safe); a fixed-order
//        gather removes even that. OS does the same (velocityCalcShader per-node loop).
//
// M1 SCOPE: force field + CPU-parity only. No integration loop (M2), no perf work (M3).
//
// PORTABILITY: uses only navigator.gpu (browser) / Deno built-in WebGPU. No DOM, no Node deps.
//
// PIPELINE (two compute passes, both f32):
//   Pass H (per-hinge, thread/hinge): theta + dihedral gradient (faithful port of
//     solver.js dihedralGrad) * coef(-k*wrap(theta-rest)) -> 8 per-branch force contributions.
//   Pass N (per-node, thread/node): GATHER incident bar forces (inline) + incident hinge
//     contributions (read Pass-H buffer) in fixed order -> net force per node.
//   Edge nodes appear in faceA/faceB/edge branches; their contributions accumulate in the
//     per-node gather exactly as solver's deduped deriv accumulation -> parity holds.

const HINGE_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read> pos: array<f32>;        // 3N
@group(0) @binding(1) var<storage,read> hidx: array<u32>;       // 8*H : a0,a1,a2,b0,b1,b2,e0,e1
@group(0) @binding(2) var<storage,read> hk: array<f32>;         // 2*H : k, restAngle
@group(0) @binding(3) var<storage,read_write> hforce: array<f32>; // 24*H : 8 vec3 force contribs
const EPS:f32 = 1.0e-12;
fn P(i:u32)->vec3<f32>{ return vec3<f32>(pos[3u*i],pos[3u*i+1u],pos[3u*i+2u]); }
fn wrapAngle(a:f32, r:f32)->f32{ return atan2(sin(a-r), cos(a-r)); }
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let h = gid.x; if(h >= arrayLength(&hk)/2u){ return; }
  let o = h*8u; let base = h*24u;
  let a0=hidx[o]; let a1=hidx[o+1u]; let a2=hidx[o+2u];
  let b0=hidx[o+3u]; let b1=hidx[o+4u]; let b2=hidx[o+5u];
  let e0=hidx[o+6u]; let e1=hidx[o+7u];
  let uA=P(a1)-P(a0); let vA=P(a2)-P(a0); let mA=cross(uA,vA); let LA=length(mA);
  let hasA = LA>EPS; var n1=vec3<f32>(0.0); if(hasA){ n1=mA/LA; }
  let uB=P(b1)-P(b0); let vB=P(b2)-P(b0); let mB=cross(uB,vB); let LB=length(mB);
  let hasB = LB>EPS; var n2=vec3<f32>(0.0); if(hasB){ n2=mB/LB; }
  let w=P(e1)-P(e0); let Le=length(w); let hasE = Le>EPS; var t=vec3<f32>(0.0); if(hasE){ t=w/Le; }
  let cRaw=dot(n1,n2); let clamped=(cRaw<=-1.0)||(cRaw>=1.0);
  var cc=cRaw; if(cRaw<=-1.0){ cc=-1.0; } else if(cRaw>=1.0){ cc=1.0; }
  let cxt=cross(n1,t); let yy=dot(cxt,n2); let theta=atan2(yy,cc);
  let coef = -hk[2u*h] * wrapAngle(theta, hk[2u*h+1u]);   // force = -k*wrap(theta-rest) * dtheta/dx
  // default zero
  for(var k=0u;k<24u;k=k+1u){ hforce[base+k]=0.0; }
  let denom=cc*cc+yy*yy;
  if(denom<=EPS){ return; }
  let g=1.0/denom; var yc=yy; if(clamped){ yc=0.0; }
  let txn2=cross(t,n2); let n2n1=cross(n2,n1);
  let P1=g*(cc*txn2 - yc*n2); let Pe=g*cc*n2n1; let P2=g*(cc*cxt - yc*n1);
  var gA0=vec3<f32>(0.0); var gA1=vec3<f32>(0.0); var gA2=vec3<f32>(0.0);
  var gB0=vec3<f32>(0.0); var gB1=vec3<f32>(0.0); var gB2=vec3<f32>(0.0);
  var gE0=vec3<f32>(0.0); var gE1=vec3<f32>(0.0);
  if(hasA){ let q1=(P1-n1*dot(n1,P1))/LA; gA0=cross(q1,vA-uA); gA1=-cross(q1,vA); gA2=cross(q1,uA); }
  if(hasB){ let q2=(P2-n2*dot(n2,P2))/LB; gB0=cross(q2,vB-uB); gB1=-cross(q2,vB); gB2=cross(q2,uB); }
  if(hasE){ let qe=(Pe-t*dot(t,Pe))/Le; gE0=-qe; gE1=qe; }
  let gs=array<vec3<f32>,8>(gA0,gA1,gA2,gB0,gB1,gB2,gE0,gE1);
  for(var k=0u;k<8u;k=k+1u){ let f=coef*gs[k];
    hforce[base+3u*k]=f.x; hforce[base+3u*k+1u]=f.y; hforce[base+3u*k+2u]=f.z; }
}`;

const NODE_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read> pos: array<f32>;        // 3N
@group(0) @binding(1) var<storage,read> hforce: array<f32>;     // 24*H per-hinge contribs
// bar CSR (incident bars per node): barOff[N+1], barOther[u32], barKL0[2*M f32 = (k,L0) pairs]
// (k and L0 packed into one buffer to stay within the portable 8-storage-buffer limit)
@group(0) @binding(2) var<storage,read> barOff: array<u32>;
@group(0) @binding(3) var<storage,read> barOther: array<u32>;
@group(0) @binding(4) var<storage,read> barKL0: array<f32>;
// hinge-contrib gather CSR: hgOff[N+1], hgSlot[u32] = hinge*8 + branch (index into hforce/3)
@group(0) @binding(5) var<storage,read> hgOff: array<u32>;
@group(0) @binding(6) var<storage,read> hgSlot: array<u32>;
@group(0) @binding(7) var<storage,read_write> force: array<f32>;  // 3N net force
fn P(i:u32)->vec3<f32>{ return vec3<f32>(pos[3u*i],pos[3u*i+1u],pos[3u*i+2u]); }
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let n = gid.x; let N = arrayLength(&barOff)-1u; if(n>=N){ return; }
  var f = vec3<f32>(0.0,0.0,0.0);
  let pn = P(n);
  // incident bars (fixed order): force on n from bar(n,other) = k*(L-L0)/L*(P(other)-P(n))
  let bl=barOff[n]; let bh=barOff[n+1u];
  for(var i=bl;i<bh;i=i+1u){
    let d = P(barOther[i]) - pn; let L = length(d);
    if(L>1.0e-12){ f = f + barKL0[2u*i]*(L-barKL0[2u*i+1u])/L * d; }
  }
  // incident hinge contributions (fixed order, gather from Pass-H buffer)
  let hl=hgOff[n]; let hh=hgOff[n+1u];
  for(var i=hl;i<hh;i=i+1u){
    let s = hgSlot[i]*3u;
    f = f + vec3<f32>(hforce[s],hforce[s+1u],hforce[s+2u]);
  }
  force[3u*n]=f.x; force[3u*n+1u]=f.y; force[3u*n+2u]=f.z;
}`;

const BAR_DAMP_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read> vel: array<f32>;        // 3N
@group(0) @binding(1) var<storage,read> barOff: array<u32>;     // N+1
@group(0) @binding(2) var<storage,read> barOther: array<u32>;   // directed incident bars
@group(0) @binding(3) var<storage,read> barD: array<f32>;       // directed D_bar
@group(0) @binding(4) var<storage,read_write> force: array<f32>; // 3N net force
fn V(i:u32)->vec3<f32>{ return vec3<f32>(vel[3u*i],vel[3u*i+1u],vel[3u*i+2u]); }
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let n = gid.x; let N = arrayLength(&barOff)-1u; if(n>=N){ return; }
  let vn = V(n);
  var f = vec3<f32>(0.0,0.0,0.0);
  let bl=barOff[n]; let bh=barOff[n+1u];
  for(var i=bl;i<bh;i=i+1u){
    f = f + barD[i] * (V(barOther[i]) - vn);
  }
  force[3u*n] = force[3u*n] + f.x;
  force[3u*n+1u] = force[3u*n+1u] + f.y;
  force[3u*n+2u] = force[3u*n+2u] + f.z;
}`;

// --- M3 gradRms reduce pass (GPU-side, replaces CPU analyticGradientFull bottleneck) ----------
// After Pass N, this.buf.force holds net force (= -∇E) per DOF.
// gradRms = sqrt( sum(force[i]^2 for free dof i) / freeCount ).
// This shader computes partial sums per workgroup; CPU sums ~31 floats and takes sqrt.
// Buffer layout (3 bindings, well within 8-buffer limit):
//   binding 0: force (3N f32, read)
//   binding 1: free_mask (3N f32, 1=free/0=fixed, read)
//   binding 2: partials (ceil(3N/256) f32, read_write)
const GRAD_RMS_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read> frc: array<f32>;           // 3N net force (= -gradE)
@group(0) @binding(1) var<storage,read> free_mask: array<f32>;     // 3N (1=free, 0=fixed)
@group(0) @binding(2) var<storage,read_write> partials: array<f32>; // ceil(3N/WG) partial sums

var<workgroup> wg_sum: array<f32, 256>;

@compute @workgroup_size(256)
fn main(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wgid: vec3u
) {
  let i = gid.x;
  let n3 = arrayLength(&frc);
  var v: f32 = 0.0;
  if (i < n3) {
    let f = frc[i];
    let m = free_mask[i];
    v = m * f * f;
  }
  wg_sum[lid.x] = v;
  workgroupBarrier();
  for (var s: u32 = 128u; s > 0u; s = s >> 1u) {
    if (lid.x < s) { wg_sum[lid.x] += wg_sum[lid.x + s]; }
    workgroupBarrier();
  }
  if (lid.x == 0u) { partials[wgid.x] = wg_sum[0u]; }
}`;

// --- M2 integration passes (velocity-Verlet, all f32 on GPU) ---------------------------------
// The basin-fragile control scalars (dt, viscousFactor=exp(-gamma*dt)) are precomputed in f64 on
// the CPU and passed as a uniform; the shader NEVER estimates omega/gamma (the spike1 crumple mode).
// One Verlet step = I1 -> (Pass H -> Pass N: recompute force) -> I2, matching dynamics.mjs relax
// lines 482-501 exactly (half-kick+drift -> accel@new x -> half-kick -> v*=viscousFactor).
//   prm = vec4<f32>(dt, halfDt=0.5*dt, viscousFactor, _).  accel a = -force/mass.  free mask: 1=free 0=fixed.
const I1_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read_write> pos: array<f32>;   // 3N
@group(0) @binding(1) var<storage,read_write> vel: array<f32>;   // 3N
@group(0) @binding(2) var<storage,read> force: array<f32>;       // 3N (a_n from prev Pass N / prime)
@group(0) @binding(3) var<storage,read> mass: array<f32>;        // N
@group(0) @binding(4) var<storage,read> freeMask: array<f32>;    // 3N (1=free,0=fixed)
@group(0) @binding(5) var<uniform> prm: vec4<f32>;               // dt, halfDt, viscousFactor, _
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let i = gid.x; if(i >= arrayLength(&pos)){ return; }
  let fm = freeMask[i];
  let a = force[i] / mass[i/3u];         // force buffer = net force = -grad(E); accel = F/m
  let vi = (vel[i] + prm.y * a) * fm;   // half-kick v+=0.5*a*dt, fixed dof -> 0
  vel[i] = vi;
  pos[i] = pos[i] + vi * prm.x;          // drift x+=v*dt (vi already 0 for fixed)
}`;

const I2_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read_write> vel: array<f32>;   // 3N
@group(0) @binding(1) var<storage,read> force: array<f32>;       // 3N (a_{n+1} from this step's Pass N)
@group(0) @binding(2) var<storage,read> mass: array<f32>;        // N
@group(0) @binding(3) var<storage,read> freeMask: array<f32>;    // 3N
@group(0) @binding(4) var<uniform> prm: vec4<f32>;               // dt, halfDt, viscousFactor, _
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let i = gid.x; if(i >= arrayLength(&vel)){ return; }
  let fm = freeMask[i];
  let a = force[i] / mass[i/3u];          // force buffer = net force = -grad(E); accel = F/m
  let vi = (vel[i] + prm.y * a) * prm.z;  // second half-kick then viscous decay v*=viscousFactor
  vel[i] = vi * fm;                       // fixed dof -> 0
}`;

const EULER_V_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read_write> vel: array<f32>;   // 3N
@group(0) @binding(1) var<storage,read> force: array<f32>;       // 3N net force
@group(0) @binding(2) var<storage,read> mass: array<f32>;        // N
@group(0) @binding(3) var<storage,read> freeMask: array<f32>;    // 3N
@group(0) @binding(4) var<uniform> prm: vec4<f32>;               // dt, halfDt, viscousFactor, _
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let i = gid.x; if(i >= arrayLength(&vel)){ return; }
  let fm = freeMask[i];
  let a = force[i] / mass[i/3u];
  vel[i] = (vel[i] + prm.x * a) * fm;
}`;

const EULER_X_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage,read_write> pos: array<f32>;   // 3N
@group(0) @binding(1) var<storage,read> vel: array<f32>;         // 3N
@group(0) @binding(2) var<storage,read> freeMask: array<f32>;    // 3N
@group(0) @binding(3) var<uniform> prm: vec4<f32>;               // dt, halfDt, viscousFactor, _
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let i = gid.x; if(i >= arrayLength(&pos)){ return; }
  pos[i] = pos[i] + freeMask[i] * vel[i] * prm.x;
}`;

export class GpuForceEngine {
  constructor() { this.device = null; this.ready = false; }

  async init(model) {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("GpuForceEngine: no WebGPU adapter");
    this.device = await adapter.requestDevice();
    const dev = this.device;
    const N = model.nodeCount;
    const hinges = model.hinges;
    const H = hinges.length;
    this.N = N; this.H = H;

    // --- per-hinge topology + params ---
    const hidx = new Uint32Array(H * 8);
    const hk = new Float32Array(H * 2);
    for (let h = 0; h < H; h += 1) {
      const g = hinges[h];
      hidx[h*8+0]=g.faceA[0]; hidx[h*8+1]=g.faceA[1]; hidx[h*8+2]=g.faceA[2];
      hidx[h*8+3]=g.faceB[0]; hidx[h*8+4]=g.faceB[1]; hidx[h*8+5]=g.faceB[2];
      hidx[h*8+6]=g.edge[0];  hidx[h*8+7]=g.edge[1];
      hk[h*2+0]=g.stiffness; hk[h*2+1]=g.restAngle;
    }
    // M2 fold ramp: keep the f32 hinge buffer + the original (capped) rest angles so setRestScale()
    // can rewrite the rest column to fraction*restAngle each ramp step (facet_bend rest=0 -> stays 0).
    this._hk = hk;
    this._hkRest0 = new Float32Array(H);
    for (let h = 0; h < H; h += 1) this._hkRest0[h] = hk[h*2+1];

    // --- bar CSR per node (each bar contributes to its 2 endpoints) ---
    const barInc = Array.from({length:N}, ()=>[]);  // {other,k,L0}
    for (const b of model.bars) {
      barInc[b.i].push([b.j, b.stiffness, b.length0]);
      barInc[b.j].push([b.i, b.stiffness, b.length0]);
    }
    const barOff = new Uint32Array(N+1);
    for (let n=0;n<N;n+=1) barOff[n+1]=barOff[n]+barInc[n].length;
    const totalBar = barOff[N];
    const barOther=new Uint32Array(totalBar), barKL0=new Float32Array(totalBar*2);
    const barNode=new Uint32Array(totalBar), barK=new Float64Array(totalBar);
    { let p=0; for(let n=0;n<N;n+=1) for(const [o,k,l] of barInc[n]){
      barNode[p]=n; barOther[p]=o; barK[p]=k; barKL0[2*p]=k; barKL0[2*p+1]=l; p+=1;
    } }
    this._barNode = barNode;
    this._barOther = barOther;
    this._barK = barK;
    this._barD = new Float32Array(totalBar);

    // --- hinge-contrib gather CSR: for each node, which (hinge*8+branch) slots feed it ---
    // branch order matches HINGE_WGSL output: faceA0,1,2, faceB0,1,2, edge0,1
    const hgInc = Array.from({length:N}, ()=>[]);
    for (let h=0; h<H; h+=1) {
      const g=hinges[h];
      const branchNodes=[g.faceA[0],g.faceA[1],g.faceA[2],g.faceB[0],g.faceB[1],g.faceB[2],g.edge[0],g.edge[1]];
      for (let br=0; br<8; br+=1) hgInc[branchNodes[br]].push(h*8+br);
    }
    const hgOff=new Uint32Array(N+1);
    for(let n=0;n<N;n+=1) hgOff[n+1]=hgOff[n]+hgInc[n].length;
    const totalHg=hgOff[N];
    const hgSlot=new Uint32Array(totalHg);
    { let p=0; for(let n=0;n<N;n+=1) for(const s of hgInc[n]){ hgSlot[p]=s; p+=1; } }

    // --- buffers ---
    const ST=GPUBufferUsage.STORAGE, CD=GPUBufferUsage.COPY_DST, CS=GPUBufferUsage.COPY_SRC;
    const mk=(a,u)=>{ const b=dev.createBuffer({size:Math.max(4,a.byteLength),usage:u}); dev.queue.writeBuffer(b,0,a); return b; };
    this.buf = {
      pos: dev.createBuffer({size:3*N*4, usage:ST|CD|CS}),  // CS: M2 position readback
      hidx: mk(hidx, ST|CD), hk: mk(hk, ST|CD),
      hforce: dev.createBuffer({size:Math.max(4,24*H*4), usage:ST|CS|CD}),
      barOff: mk(barOff, ST|CD), barOther: mk(barOther, ST|CD), barKL0: mk(barKL0, ST|CD),
      barD: mk(this._barD, ST|CD),
      hgOff: mk(hgOff, ST|CD), hgSlot: mk(hgSlot, ST|CD),
      force: dev.createBuffer({size:3*N*4, usage:ST|CS}),
      readback: dev.createBuffer({size:3*N*4, usage:CD|GPUBufferUsage.MAP_READ}),
    };

    // --- pipelines ---
    this.pipeH = dev.createComputePipeline({layout:"auto", compute:{module:dev.createShaderModule({code:HINGE_WGSL}), entryPoint:"main"}});
    this.pipeN = dev.createComputePipeline({layout:"auto", compute:{module:dev.createShaderModule({code:NODE_WGSL}), entryPoint:"main"}});
    this.bindH = dev.createBindGroup({layout:this.pipeH.getBindGroupLayout(0), entries:[
      {binding:0,resource:{buffer:this.buf.pos}},{binding:1,resource:{buffer:this.buf.hidx}},
      {binding:2,resource:{buffer:this.buf.hk}},{binding:3,resource:{buffer:this.buf.hforce}}]});
    this.bindN = dev.createBindGroup({layout:this.pipeN.getBindGroupLayout(0), entries:[
      {binding:0,resource:{buffer:this.buf.pos}},{binding:1,resource:{buffer:this.buf.hforce}},
      {binding:2,resource:{buffer:this.buf.barOff}},{binding:3,resource:{buffer:this.buf.barOther}},
      {binding:4,resource:{buffer:this.buf.barKL0}},
      {binding:5,resource:{buffer:this.buf.hgOff}},{binding:6,resource:{buffer:this.buf.hgSlot}},
      {binding:7,resource:{buffer:this.buf.force}}]});
    this.ready = true;
    return this;
  }

  /** GPU f32 net force per node for the given flat Float32Array(3N) positions. */
  async computeForces(positionsF32) {
    if (!this.ready) throw new Error("GpuForceEngine: call init(model) first");
    const dev = this.device, N=this.N, H=this.H;
    const pos = positionsF32 instanceof Float32Array ? positionsF32 : Float32Array.from(positionsF32);
    dev.queue.writeBuffer(this.buf.pos, 0, pos);
    const enc = dev.createCommandEncoder();
    { const p=enc.beginComputePass(); p.setPipeline(this.pipeH); p.setBindGroup(0,this.bindH); p.dispatchWorkgroups(Math.ceil(H/64)); p.end(); }
    { const p=enc.beginComputePass(); p.setPipeline(this.pipeN); p.setBindGroup(0,this.bindN); p.dispatchWorkgroups(Math.ceil(N/64)); p.end(); }
    enc.copyBufferToBuffer(this.buf.force, 0, this.buf.readback, 0, 3*N*4);
    dev.queue.submit([enc.finish()]);
    await this.buf.readback.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(this.buf.readback.getMappedRange().slice(0));
    this.buf.readback.unmap();
    return out;
  }

  // ---- M2 GPU velocity-Verlet integrator (built on the M1 Pass H / Pass N force kernel) ----------
  // masses: Float64Array(N) lumped masses (CPU f64 precompute). free: Uint8Array(3N) 1=free/0=fixed.
  // Both are computed in f64 by the harness (dynamics.lumpedMasses / buildFreeMask) — the spike1
  // rescue keeps every basin-fragile scalar out of the shader.
  initIntegrator({ masses, free }) {
    if (!this.ready) throw new Error("GpuForceEngine: call init(model) first");
    const dev = this.device, N = this.N, n3 = 3 * N;
    const ST = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC,
          UF = GPUBufferUsage.UNIFORM, MR = GPUBufferUsage.MAP_READ;
    const massF = Float32Array.from(masses);
    const freeF = new Float32Array(n3); for (let i = 0; i < n3; i += 1) freeF[i] = free[i] ? 1 : 0;
    const mkb = (a, u) => { const b = dev.createBuffer({ size: Math.max(4, a.byteLength), usage: u }); dev.queue.writeBuffer(b, 0, a); return b; };
    this.ibuf = {
      vel: dev.createBuffer({ size: n3 * 4, usage: ST | CD | CS }),   // zero-initialised on demand
      mass: mkb(massF, ST | CD),
      free: mkb(freeF, ST | CD),
      prm: dev.createBuffer({ size: 16, usage: UF | CD }),            // vec4: dt, halfDt, viscousFactor, _
      posRead: dev.createBuffer({ size: n3 * 4, usage: CD | MR }),
      velRead: dev.createBuffer({ size: n3 * 4, usage: CD | MR }),
    };
    this.pipeI1 = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: I1_WGSL }), entryPoint: "main" } });
    this.pipeI2 = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: I2_WGSL }), entryPoint: "main" } });
    this.pipeEV = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: EULER_V_WGSL }), entryPoint: "main" } });
    this.pipeEX = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: EULER_X_WGSL }), entryPoint: "main" } });
    this.pipeBD = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: BAR_DAMP_WGSL }), entryPoint: "main" } });
    this.bindI1 = dev.createBindGroup({ layout: this.pipeI1.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.buf.pos } }, { binding: 1, resource: { buffer: this.ibuf.vel } },
      { binding: 2, resource: { buffer: this.buf.force } }, { binding: 3, resource: { buffer: this.ibuf.mass } },
      { binding: 4, resource: { buffer: this.ibuf.free } }, { binding: 5, resource: { buffer: this.ibuf.prm } } ] });
    this.bindI2 = dev.createBindGroup({ layout: this.pipeI2.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.ibuf.vel } }, { binding: 1, resource: { buffer: this.buf.force } },
      { binding: 2, resource: { buffer: this.ibuf.mass } }, { binding: 3, resource: { buffer: this.ibuf.free } },
      { binding: 4, resource: { buffer: this.ibuf.prm } } ] });
    this.bindBD = dev.createBindGroup({ layout: this.pipeBD.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.ibuf.vel } },
      { binding: 1, resource: { buffer: this.buf.barOff } },
      { binding: 2, resource: { buffer: this.buf.barOther } },
      { binding: 3, resource: { buffer: this.buf.barD } },
      { binding: 4, resource: { buffer: this.buf.force } },
    ]});
    this.bindEV = dev.createBindGroup({ layout: this.pipeEV.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.ibuf.vel } },
      { binding: 1, resource: { buffer: this.buf.force } },
      { binding: 2, resource: { buffer: this.ibuf.mass } },
      { binding: 3, resource: { buffer: this.ibuf.free } },
      { binding: 4, resource: { buffer: this.ibuf.prm } },
    ]});
    this.bindEX = dev.createBindGroup({ layout: this.pipeEX.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.buf.pos } },
      { binding: 1, resource: { buffer: this.ibuf.vel } },
      { binding: 2, resource: { buffer: this.ibuf.free } },
      { binding: 3, resource: { buffer: this.ibuf.prm } },
    ]});

    // --- M3 gradRms reduce pipeline (3 bindings: force, freeMask, partials) ---
    const WG_GR = 256;
    this._freeCount = 0; for (let i = 0; i < freeF.length; i++) if (freeF[i] > 0.5) this._freeCount++;
    this._numPartials = Math.ceil(n3 / WG_GR);
    this.ibuf.partials = dev.createBuffer({ size: this._numPartials * 4, usage: ST | CS });
    this.ibuf.grRead   = dev.createBuffer({ size: this._numPartials * 4, usage: CD | MR });
    this.pipeGR = dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: GRAD_RMS_WGSL }), entryPoint: "main" } });
    this.bindGR = dev.createBindGroup({ layout: this.pipeGR.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.buf.force } },
      { binding: 1, resource: { buffer: this.ibuf.free } },
      { binding: 2, resource: { buffer: this.ibuf.partials } }
    ]});

    this.integratorReady = true;
    return this;
  }

  /** Rewrite the hinge rest column to fraction*restAngle (ramp step). facet_bend rest=0 stays 0. */
  setRestScale(fraction) {
    const H = this.H, hk = this._hk;
    for (let h = 0; h < H; h += 1) hk[h*2+1] = this._hkRest0[h] * fraction;
    this.device.queue.writeBuffer(this.buf.hk, 0, hk);
  }

  /** Set the f64-precomputed control scalars (dt, viscousFactor=exp(-gamma*dt)) for the current step. */
  setIntegratorParams({ dt, viscousFactor }) {
    this.device.queue.writeBuffer(this.ibuf.prm, 0, new Float32Array([dt, 0.5 * dt, viscousFactor, 0]));
  }

  /** Enable OS-style per-bar dashpots for the live preview lane only. */
  setBarDashpot({ masses, zeta = 0.45 } = {}) {
    if (!this.ready) throw new Error("GpuForceEngine: call init(model) before setBarDashpot()");
    if (!masses || masses.length < this.N) throw new Error("GpuForceEngine: setBarDashpot requires masses");
    const d = this._barD;
    const z = Math.max(0, Number(zeta));
    for (let i = 0; i < d.length; i += 1) {
      const a = this._barNode[i];
      const b = this._barOther[i];
      const k = Math.max(0, this._barK[i]);
      const m = Math.max(0, Math.min(Number(masses[a]), Number(masses[b])));
      d[i] = Number.isFinite(k) && Number.isFinite(m) ? z * 2.0 * Math.sqrt(k * m) : 0;
    }
    this.device.queue.writeBuffer(this.buf.barD, 0, d);
    this.barDashpotEnabled = z > 0 && d.length > 0;
  }

  clearBarDashpot() {
    if (!this.ready) return;
    this._barD.fill(0);
    this.device.queue.writeBuffer(this.buf.barD, 0, this._barD);
    this.barDashpotEnabled = false;
  }

  /** Upload f32 positions into the live GPU position buffer (ramp warm-start / seeded flat start). */
  uploadPositions(posF32) {
    const p = posF32 instanceof Float32Array ? posF32 : Float32Array.from(posF32);
    this.device.queue.writeBuffer(this.buf.pos, 0, p);
  }

  /** Reset velocities to zero (used on session creation; live slider target changes preserve velocity). */
  zeroVelocity() {
    this.device.queue.writeBuffer(this.ibuf.vel, 0, new Float32Array(3 * this.N));
  }

  /** Populate the force buffer = net force (a_0 source) at the current GPU positions (Pass H -> Pass N). */
  primeForces() {
    const dev = this.device, N = this.N, H = this.H, enc = dev.createCommandEncoder();
    { const p = enc.beginComputePass(); p.setPipeline(this.pipeH); p.setBindGroup(0, this.bindH); p.dispatchWorkgroups(Math.ceil(H/64)); p.end(); }
    { const p = enc.beginComputePass(); p.setPipeline(this.pipeN); p.setBindGroup(0, this.bindN); p.dispatchWorkgroups(Math.ceil(N/64)); p.end(); }
    dev.queue.submit([enc.finish()]);
  }

  _encodeBarDamping(enc) {
    if (!this.integratorReady) throw new Error("GpuForceEngine: call initIntegrator() before live damping");
    const p = enc.beginComputePass();
    p.setPipeline(this.pipeBD);
    p.setBindGroup(0, this.bindBD);
    p.dispatchWorkgroups(Math.ceil(this.N / 64));
    p.end();
  }

  /** Populate force with elastic forces plus live-only bar dashpots. */
  primeForcesLiveDamped() {
    const dev = this.device, N = this.N, H = this.H, enc = dev.createCommandEncoder();
    { const p = enc.beginComputePass(); p.setPipeline(this.pipeH); p.setBindGroup(0, this.bindH); p.dispatchWorkgroups(Math.ceil(H/64)); p.end(); }
    { const p = enc.beginComputePass(); p.setPipeline(this.pipeN); p.setBindGroup(0, this.bindN); p.dispatchWorkgroups(Math.ceil(N/64)); p.end(); }
    this._encodeBarDamping(enc);
    dev.queue.submit([enc.finish()]);
  }

  /** Run nSteps velocity-Verlet steps fully on the GPU (no CPU readback). Force buffer must hold a_n
   *  on entry (call primeForces() once at the start of each ramp step).
   *  SUBMITS IN SMALL CHUNKS: a single command encoder with thousands of compute passes overruns the
   *  OS GPU watchdog -> device lost / mapAsync blocks at 0% CPU (the M2 deno hang). chunkSteps keeps
   *  each submit short (chunkSteps*4 passes); the queue serialises chunks in order so the integration
   *  is identical, just split across submits. */
  integrate(nSteps, chunkSteps = 50) {
    const dev = this.device, N = this.N, H = this.H, n3 = 3 * N;
    const wI = Math.ceil(n3/64), wH = Math.ceil(H/64), wN = Math.ceil(N/64);
    let done = 0;
    while (done < nSteps) {
      const k = Math.min(chunkSteps, nSteps - done);
      const enc = dev.createCommandEncoder();
      for (let s = 0; s < k; s += 1) {
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeI1); p.setBindGroup(0, this.bindI1); p.dispatchWorkgroups(wI); p.end(); }   // half-kick + drift (a_n)
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeH);  p.setBindGroup(0, this.bindH);  p.dispatchWorkgroups(wH); p.end(); }   // recompute hinge force @ x_{n+1}
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeN);  p.setBindGroup(0, this.bindN);  p.dispatchWorkgroups(wN); p.end(); }   // gather net force = a_{n+1}
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeI2); p.setBindGroup(0, this.bindI2); p.dispatchWorkgroups(wI); p.end(); }   // half-kick (a_{n+1}) + viscous decay
      }
      dev.queue.submit([enc.finish()]);
      done += k;
    }
  }

  /** Live-preview velocity-Verlet with OS-style bar dashpots. Batch integrate() is unchanged. */
  integrateLiveDamped(nSteps, chunkSteps = 25) {
    const dev = this.device, N = this.N, H = this.H, n3 = 3 * N;
    const wI = Math.ceil(n3/64), wH = Math.ceil(H/64), wN = Math.ceil(N/64);
    let done = 0;
    while (done < nSteps) {
      const k = Math.min(chunkSteps, nSteps - done);
      const enc = dev.createCommandEncoder();
      for (let s = 0; s < k; s += 1) {
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeI1); p.setBindGroup(0, this.bindI1); p.dispatchWorkgroups(wI); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeH);  p.setBindGroup(0, this.bindH);  p.dispatchWorkgroups(wH); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeN);  p.setBindGroup(0, this.bindN);  p.dispatchWorkgroups(wN); p.end(); }
        this._encodeBarDamping(enc);
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeI2); p.setBindGroup(0, this.bindI2); p.dispatchWorkgroups(wI); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeH);  p.setBindGroup(0, this.bindH);  p.dispatchWorkgroups(wH); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeN);  p.setBindGroup(0, this.bindN);  p.dispatchWorkgroups(wN); p.end(); }
        this._encodeBarDamping(enc);
      }
      dev.queue.submit([enc.finish()]);
      done += k;
    }
  }

  /** Live-preview OS-style semi-implicit Euler with per-bar dashpots. Batch integrate() is unchanged. */
  integrateLiveEulerDamped(nSteps, chunkSteps = 50) {
    const dev = this.device, N = this.N, H = this.H, n3 = 3 * N;
    const wI = Math.ceil(n3/64), wH = Math.ceil(H/64), wN = Math.ceil(N/64);
    let done = 0;
    while (done < nSteps) {
      const k = Math.min(chunkSteps, nSteps - done);
      const enc = dev.createCommandEncoder();
      for (let s = 0; s < k; s += 1) {
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeH);  p.setBindGroup(0, this.bindH);  p.dispatchWorkgroups(wH); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeN);  p.setBindGroup(0, this.bindN);  p.dispatchWorkgroups(wN); p.end(); }
        this._encodeBarDamping(enc);
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeEV); p.setBindGroup(0, this.bindEV); p.dispatchWorkgroups(wI); p.end(); }
        { const p = enc.beginComputePass(); p.setPipeline(this.pipeEX); p.setBindGroup(0, this.bindEX); p.dispatchWorkgroups(wI); p.end(); }
      }
      dev.queue.submit([enc.finish()]);
      done += k;
    }
  }

  /** Read back current GPU positions as Float32Array(3N). */
  async readPositions() {
    const dev = this.device, n3 = 3 * this.N, enc = dev.createCommandEncoder();
    enc.copyBufferToBuffer(this.buf.pos, 0, this.ibuf.posRead, 0, n3 * 4);
    dev.queue.submit([enc.finish()]);
    await this.ibuf.posRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(this.ibuf.posRead.getMappedRange().slice(0));
    this.ibuf.posRead.unmap();
    return out;
  }

  /** Read back current GPU velocities as Float32Array(3N) (for kinetic-energy convergence checks). */
  async readVelocities() {
    const dev = this.device, n3 = 3 * this.N, enc = dev.createCommandEncoder();
    enc.copyBufferToBuffer(this.ibuf.vel, 0, this.ibuf.velRead, 0, n3 * 4);
    dev.queue.submit([enc.finish()]);
    await this.ibuf.velRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(this.ibuf.velRead.getMappedRange().slice(0));
    this.ibuf.velRead.unmap();
    return out;
  }

  /** Compute gradRms on the GPU from the current force buffer (after Pass N / integrate).
   *  Returns sqrt( sum(force[i]^2 for free dof i) / freeCount ) as a JS number.
   *  Requires initIntegrator() to have been called (creates reduce pipeline + buffers).
   *  Force buffer must hold current net force — valid immediately after integrate() or primeForces().
   *  IMPORTANT: force = -gradE, but squared → same result as gradRms from gradientFull. */
  async computeGradRms() {
    if (!this.integratorReady) throw new Error("GpuForceEngine: call initIntegrator() before computeGradRms()");
    const dev = this.device, nP = this._numPartials;
    const enc = dev.createCommandEncoder();
    { const p = enc.beginComputePass(); p.setPipeline(this.pipeGR); p.setBindGroup(0, this.bindGR);
      p.dispatchWorkgroups(nP); p.end(); }
    enc.copyBufferToBuffer(this.ibuf.partials, 0, this.ibuf.grRead, 0, nP * 4);
    dev.queue.submit([enc.finish()]);
    await this.ibuf.grRead.mapAsync(GPUMapMode.READ);
    const pArr = new Float32Array(this.ibuf.grRead.getMappedRange().slice(0));
    this.ibuf.grRead.unmap();
    let sumSq = 0; for (let i = 0; i < nP; i++) sumSq += pArr[i];
    return Math.sqrt(sumSq / Math.max(1, this._freeCount));
  }

  destroy() { if (this.device) this.device.destroy?.(); this.ready=false; }
}
