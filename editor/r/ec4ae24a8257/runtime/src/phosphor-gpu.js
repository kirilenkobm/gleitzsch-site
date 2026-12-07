import { PhosphorPolicy, phosphorSize } from './model.js';

const CONTROL_KEYS = ['surfaceStructure', 'phosphorAmount', 'phosphorSize', 'phosphorDrive',
  'phosphorSoftness', 'screenNoise', 'screenNoiseVariation'];
export const phosphorShaderUrl = new URL('../shaders/phosphor.wgsl', import.meta.url);
// Legacy standalone shader probes may omit policy; the production worker
// always supplies the common C++/Metal/GLES policy from the Wasm bridge.
export const PhosphorOptics=Object.freeze({BALANCED:'balanced',PROJECTED:'projected',LEGACY:'legacy',SEQUENTIAL:'projected-sequential',OFF:'off'});
export const PhosphorGpuPolicy = Object.freeze({materialTileSize:8,nodeFloatStride:16,blurChunkLength:64});
const f32 = Math.fround;
const bytesOf = value => new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
const nearestEven = value => {
  const integer = Math.floor(value), fraction = value - integer;
  return integer + Number(fraction > .5 || (fraction === .5 && (integer & 1)));
};

function geometry(width, height, size) {
  const cellScale = Math.min(width, height) / 720;
  const columns = Math.max(1, nearestEven(width / Math.max(1, size * cellScale)));
  const rows = Math.max(1, nearestEven(height / Math.max(1, size * .82 * cellScale)));
  return {columns, rows, px:f32(width / columns), py:f32(height / rows),
    scale:Math.max(.25, f32(f32(Math.min(width, height)) / 720)),
    paddedWidth:width * 2 + 40, paddedHeight:height * 2 + 40, pad:20,
    reducedBroad:Math.min(width, height) >= 512};
}

function kernel(sigma) {
  const radius = Math.floor(4 * sigma + .5), values = [], denominator = sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const value = Math.exp(-.5 * (i * i) / denominator);
    values.push(value); sum += value;
  }
  return values.map(value => value / sum);
}

// This is the canonical separable aperture plan, not a replacement drawing.
// Cell centres retain the C++ float rounding; weights are generated in double
// and converted to FP32 once, as in the qualified native fixture exporter.
function aperture(count, length, pitch, phase, sigma) {
  const responses = Array.from({length}, () => []), weights = kernel(sigma);
  const radius = (weights.length - 1) / 2;
  for (let cell = 0; cell < count; cell++) {
    const center = f32(f32(f32(cell + .5) * pitch) - .5);
    const position = f32(f32(f32(f32(f32(center + f32(phase * pitch)) + .5) * 2) - .5) + 20);
    const left = Math.floor(position), fraction = f32(position - left);
    for (let target = Math.max(0, left - radius); target <= Math.min(length - 1, left + 1 + radius); target++) {
      let weight = 0;
      if (Math.abs(target - left) <= radius) weight += f32(1 - fraction) * weights[target - left + radius];
      if (Math.abs(target - left - 1) <= radius) weight += fraction * weights[target - left - 1 + radius];
      if (weight > 0) responses[target].push([cell, weight]);
    }
  }
  const offsets = new Uint32Array(length + 1);
  for (let i = 0; i < length; i++) offsets[i + 1] = offsets[i] + responses[i].length;
  const entries = new ArrayBuffer(offsets[length] * 8), indices = new Uint32Array(entries), values = new Float32Array(entries);
  for (let i = 0; i < length; i++) responses[i].forEach(([cell, weight], j) => {
    const index = (offsets[i] + j) * 2; indices[index] = cell; values[index + 1] = weight;
  });
  return {offsets:bytesOf(offsets), entries:new Uint8Array(entries), contributions:offsets[length]};
}

export function phosphorPlan(width, height, controls, g = geometry(width, height, controls[2]), {includeLegacyApertures=true}={}) {
  const files = {}, apertures = [], blurRecipes = {};
  const phaseX = [-1 / 3, 0, 1 / 3].map(f32), phaseY = [.025, 0, -.025].map(f32);
  const sigmaX = [.125, .115, .140], sigmaY = [.225, .210, .240];
  if(includeLegacyApertures)for (let channel = 0; channel < 3; channel++) for (const lobe of ['sharp', 'skirt']) {
    const sx = sigmaX[channel] * g.px * 2 * (lobe === 'skirt' ? 1.70 : 1);
    const sy = sigmaY[channel] * g.py * 2 * (lobe === 'skirt' ? 1.65 : 1);
    const item = {channel, lobe};
    for (const axis of ['x', 'y']) {
      const a = aperture(axis === 'x' ? g.columns : g.rows, axis === 'x' ? g.paddedWidth : g.paddedHeight,
        axis === 'x' ? g.px : g.py, axis === 'x' ? phaseX[channel] : phaseY[channel], axis === 'x' ? sx : sy);
      const prefix = `csr-${channel}-${lobe}-${axis}`;
      item[axis] = {offsets:prefix + '-offsets', entries:prefix + '-entries', contributions:a.contributions};
      files[item[axis].offsets] = a.offsets; files[item[axis].entries] = a.entries;
    }
    apertures.push(item);
  }
  const blur = (name, sigma, forceFir = false) => {
    if (forceFir || sigma <= 3.5) {
      const weights = new Float32Array(kernel(sigma)), filename = name + '-weights';
      files[filename] = bytesOf(weights); blurRecipes[name] = {kind:'fir', weights:filename, radius:(weights.length - 1) / 2};
    } else {
      let low = Math.floor(Math.sqrt(12 * sigma * sigma / 3 + 1)); if (!(low & 1)) low--;
      const high = low + 2;
      const lowerCount = Math.min(3, Math.max(0, Math.floor((12 * sigma * sigma - 3 * low * low - 12 * low - 9) / (-4 * low - 4) + .5)));
      blurRecipes[name] = {kind:'box3', radii:[0, 1, 2].map(i => ((i < lowerCount ? low : high) - 1) / 2)};
    }
  };
  blur('tight2x', 1.45 * g.scale * 2);
  for (const [name, spread] of [['broad1', 5.2], ['broad2', 11]]) {
    const sigma = spread * g.scale * 2;
    blur(name + 'Native', Math.sqrt(Math.max(.01, sigma * sigma * .25 - .25)));
    blur(name + '_2x', sigma);
  }
  blur('softTight', 2.40 * g.scale, true); blur('softBroad', 7 * g.scale);
  return {manifest:{width, height, controls, geometry:g, apertures, blurRecipes,
    lookup:{linear:'linear.f32', encoded:'encoded.f32'},
    noise:{envelope:'noise-envelope.f32', fine:'noise-fine.f32', chroma:'noise-chroma.f32'}}, files};
}

const bindings = {
  materialRaster:[6,9,12,13,14], materialBlend:[1,2,6,9],
  integrateProjected:[1,2,6,7,16], projectedY:[7,8,15,16], projectedX:[7,8,15,16], toneProjected:[2,6,9,15], projectedYAll:[7,8,15,16], toneProjectedAll:[2,6,7,8,9,15],
  regionY:[7,8,15,16], broadField:[7,8,15,16], coreTone:[2,6,7,8,9,15],
  softPrepareReduced:[2,5,6], softFinishReduced:[1,2,4,6,9,10],
  integrate:[1,2,5,6,7], apertureY:[3,5,7,8], apertureCropX:[3,5,7,8],
  fir:[3,5,6], firAccumulate:[3,5,6], box:[3,5], scale:[3,5], accumulate:[3,5],
  downsample:[3,5], toneAmount:[2,3,4,6,9], softPrepare:[1,2,5,6],
  softFinish:[2,3,4,6,9,10], noise:[2,6,9], outputTexture:[2,11],
};

export class PhosphorGpu {
  static async create(device, code, {compact=true,policy=PhosphorGpuPolicy,optics=PhosphorOptics.BALANCED}={}) {
    if(policy.nodeFloatStride!==16||!Number.isInteger(policy.materialTileSize)||policy.materialTileSize<1||!Number.isInteger(policy.blurChunkLength)||policy.blurChunkLength<1||policy.blurChunkLength>256)throw new Error('Unsupported Phosphor GPU policy');
    const half=compact&&device.features.has('shader-f16');
    if(half)code='enable f16;\n'+code.replace('alias Field = vec4<f32>;', 'alias Field = vec4<f16>;');
    const module = device.createShaderModule({ code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter(message => message.type === 'error');
    if (errors.length) throw new Error(errors.map(message => message.message).join('\n'));
    const self = new PhosphorGpu(device);
    self.fieldBytes=half?8:16;
    self.policy=Object.freeze({...policy});
    self.optics=optics;
    self.module=module;
    return self;
  }

  constructor(device) { this.device=device; this.policy=PhosphorGpuPolicy; this.pipelines={}; this.buffers=new Map(); this.uniforms=[]; this.geometryKey=null; }

  async preparePipelines(entries) {
    await Promise.all([...new Set(entries)].filter(entryPoint=>!this.pipelines[entryPoint]).map(async entryPoint=>{
      this.pipelines[entryPoint]=await this.device.createComputePipelineAsync({
        layout:'auto',compute:{module:this.module,entryPoint},
      });
    }));
  }

  buffer(name, size, contents = null) {
    const limit=Math.min(this.device.limits.maxStorageBufferBindingSize,this.device.limits.maxBufferSize);
    if(!Number.isSafeInteger(size)||size<0||size>limit)throw new Error('Phosphor buffer exceeds GPU storage limit: '+name);
    const existing=this.buffers.get(name);
    if (existing && existing.size >= size) {
      if(contents)this.device.queue.writeBuffer(existing,0,contents);
      return existing;
    }
    existing?.destroy();
    const buffer=this.device.createBuffer({label:name,size:Math.max(4,(size+3)&~3),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    this.buffers.set(name,buffer);
    if(contents)this.device.queue.writeBuffer(buffer,0,contents);
    return buffer;
  }

  initialize(manifest, files, projectedPlan=null) {
    const retained=new Set(['original','material','lookup','noise','finalBytes','materialNodes','materialOffsets','materialIndices','materialBase']);
    for(const [name,buffer]of this.buffers)if(!retained.has(name)){buffer.destroy();this.buffers.delete(name);}
    this.manifest=manifest;this.projectedPlan=projectedPlan;
    this.split=this.optics===PhosphorOptics.BALANCED&&!!projectedPlan?.core;
    const {width:w,height:h,geometry:g}=manifest;
    const n=w*h;
    this.raw=this.buffer('original',n*4);
    this.material=this.buffer('material',n*4);
    if(!this.lookup){
      const lookup=new Uint8Array((256+65536)*4);
      lookup.set(files[manifest.lookup.linear]);lookup.set(files[manifest.lookup.encoded],256*4);
      this.lookup=this.buffer('lookup',lookup.byteLength,lookup);
    }
    if(manifest.controls[5]>0&&this.noiseSize!==w+'x'+h){
      const noise=new Uint8Array(n*5*4);noise.set(files[manifest.noise.envelope]);noise.set(files[manifest.noise.fine],n*4);noise.set(files[manifest.noise.chroma],n*8);
      this.noise=this.buffer('noise',noise.byteLength,noise);this.noiseSize=w+'x'+h;
    }else if(manifest.controls[5]<=0){
      this.buffers.get('noise')?.destroy();this.buffers.delete('noise');this.noise=null;this.noiseSize=null;
    }
    if(manifest.controls[1]>0){
    const footprints=new Uint32Array((g.columns+g.rows)*2);
    for(let x=0;x<g.columns;x++){footprints[x*2]=Math.max(0,Math.floor(x*w/g.columns+.5));footprints[x*2+1]=Math.min(w,Math.floor((x+1)*w/g.columns+.5));}
    for(let y=0;y<g.rows;y++){const offset=g.columns*2+y*2;footprints[offset]=Math.max(0,Math.floor(y*h/g.rows+.5));footprints[offset+1]=Math.min(h,Math.floor((y+1)*h/g.rows+.5));}
    this.footprints=this.buffer('footprints',footprints.byteLength,footprints);
    if(!projectedPlan){
    this.csr={};
    for(const axis of ['x','y']){
      const count=axis==='x'?g.paddedWidth:g.paddedHeight;
      const contributions=manifest.apertures.reduce((sum,item)=>sum+item[axis].contributions,0);
      const offsets=new Uint32Array(6*(count+1));const entries=new Uint8Array(contributions*8);let entryBase=0;
      manifest.apertures.forEach((item,index)=>{
        const src=new Uint32Array(files[item[axis].offsets].buffer,files[item[axis].offsets].byteOffset, count+1);
        for(let j=0;j<src.length;j++)offsets[index*(count+1)+j]=src[j]+entryBase;
        entries.set(files[item[axis].entries],entryBase*8);entryBase+=item[axis].contributions;
      });
      this.csr[axis]={offsets:this.buffer(axis+'-offsets',offsets.byteLength,offsets),entries:this.buffer(axis+'-entries',entries.byteLength,entries)};
    }
    }
    this.weights={};
    for(const [key,value]of Object.entries(manifest.blurRecipes))if(value.kind==='fir')this.weights[key]=this.buffer(key+'-weights',files[value.weights].byteLength,files[value.weights]);
    this.weights.reconstruct=this.buffer('reconstruct-weights',12,new Float32Array([.125,.75,.125]));
    const f=(name,count)=>this.buffer(name,count*(this.fieldBytes??16));
    if(this.split){
      this.regionCsr={};
      for(const name of ['core','broad']){
        this.regionCsr[name]={};
        for(const axis of ['x','y']){
          const a=projectedPlan[name][axis];
          this.regionCsr[name][axis]={offsets:this.buffer(name+'-'+axis+'-offsets',a.offsets.byteLength,a.offsets),entries:this.buffer(name+'-'+axis+'-entries',a.entries.byteLength,a.entries)};
        }
      }
      const {core,broad,softness}=projectedPlan,workCount=broad.width*broad.height;
      this.projectedCells=this.buffer('projectedCells',g.columns*g.rows*16);
      const headCount=2*core.spreadCount*g.columns*h;
      this.projectedY=this.buffer('projectedY',(headCount+workCount)*16);
      this.broadY=this.buffer('broadY',2*broad.spreadCount*g.columns*broad.height*16);
      this.softLinear=this.projectedY;this.softTight=f('softTight',workCount);this.softFar=f('softFar',workCount);this.temp=f('temp',workCount);
      this.softRecipes=softness;
      for(const stage of ['tight','broad'])for(const axis of ['x','y']){
        const recipe=softness[stage][axis];
        if(recipe.kind==='fir')this.weights['balanced-'+stage+'-'+axis]=this.buffer('balanced-'+stage+'-'+axis+'-weights',recipe.weights.byteLength,recipe.weights);
      }
    }else if(projectedPlan){
      this.projectedCsr={};
      for(const axis of ['x','y']){
        const a=projectedPlan[axis];
        this.projectedCsr[axis]={offsets:this.buffer('projected-'+axis+'-offsets',a.offsets.byteLength,a.offsets),entries:this.buffer('projected-'+axis+'-entries',a.entries.byteLength,a.entries)};
      }
      this.projectedCells=this.buffer('projectedCells',g.columns*g.rows*16);
      const sequential=this.optics===PhosphorOptics.SEQUENTIAL;
      this.projectedY=this.buffer('projectedY',Math.max(g.columns*h*16*(sequential?1:8),sequential?0:n*(this.fieldBytes??16)));
      this.projectedAccum=sequential?this.buffer('projectedAccum',n*16):null;
      this.softLinear=sequential?this.projectedAccum:this.projectedY;this.softTight=f('softTight',n);this.softFar=f('softFar',n);this.temp=f('temp',n);
    }else{
    this.cells=f('cells',g.columns*g.rows);this.yScratch=f('yScratch',g.columns*g.paddedHeight);
    this.core=f('core',n*4);this.accum=f('accum',n*4);this.temp=f('temp',n*4);
    this.tightBlur=manifest.blurRecipes.tight2x.kind==='fir'?null:f('tightBlur',n*4);
    this.nativeCore=f('nativeCore',n);this.nativeFar=f('nativeFar',n);this.nativeBlur=g.reducedBroad?this.core:f('nativeBlur',n*4);
    this.softLinear=this.core;this.softTight=this.accum;this.softFar=this.nativeCore;
    }
    this.phosphorBytes=this.buffer('phosphorBytes',n*4);this.softBytes=this.buffer('softBytes',n*4);
    }else{
      const retained=new Set(['original','material','lookup','noise','finalBytes','materialNodes','materialOffsets','materialIndices','materialBase']);
      for(const [name,buffer]of this.buffers)if(!retained.has(name)){buffer.destroy();this.buffers.delete(name);}
    }
    this.finalBytes=this.buffer('finalBytes',n*4);
    this.outputTexture?.destroy();this.outputTexture=this.device.createTexture({label:'phosphor-output',size:[w,h],format:'rgba8unorm',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    this.allocatedBytes=[...this.buffers.values()].reduce((sum,buffer)=>sum+buffer.size,0);
  }

  parameters(width,height,inputWidth,inputHeight,{mode=0,axis=0,radius=0,gain=0,region=null}={}) {
    const m=this.manifest,g=m.geometry,k=m.controls;
    const data=new ArrayBuffer(128),u=new Uint32Array(data),f=new Float32Array(data);
    u.set([m.width,m.height,g.columns,g.rows,width,height,inputWidth,inputHeight,mode,axis,radius,this.materialPlan?.tileColumns??0]);
    f.set([k[1],k[3],k[4],k[5],g.px,g.py,g.scale,k[6],gain,k[0],this.materialPlan?.tileSize??this.policy.materialTileSize,0],12);
    f.set(this.projectedPlan?.gains??[0,0,0,0],24);
    u.set([this.split?this.projectedPlan.broad.width:m.width,this.split?this.projectedPlan.broad.height:m.height,
      region?.spreadCount??0,region?.firstSpread??0],28);
    return data;
  }

  pass(name,width,height,resources,options={}) {
    const pipeline=this.pipelines[name],slot=this.passIndex++;
    if(!this.uniforms[slot])this.uniforms[slot]=this.device.createBuffer({size:128,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const params=this.parameters(width,height,options.inputWidth??width,options.inputHeight??height,options);
    this.device.queue.writeBuffer(this.uniforms[slot],0,params);
    const dispatch=name==='box'?[Math.ceil((options.axis===1?width:height)*Math.ceil((options.axis===1?height:width)/this.policy.blurChunkLength)/64),1,1]:[Math.ceil(width/8),Math.ceil(height/8),options.layers??1];
    this.trace.push({kind:'pass',kernel:name,paramsWords:Array.from(new Uint32Array(params)),bindings:Object.fromEntries(bindings[name].map(binding=>[binding,resources[binding].label])),dispatch});
    const entries=[{binding:0,resource:{buffer:this.uniforms[slot]}},...bindings[name].map(binding=>({binding,resource:binding===11?resources[binding].createView():{buffer:resources[binding]}}))];
    const group=this.device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
    const compute=this.encoder.beginComputePass({label:name});compute.setPipeline(pipeline);compute.setBindGroup(0,group);compute.dispatchWorkgroups(...dispatch);compute.end();
  }

  blurRecipe(input,output,width,height,recipe,key) {
    if(recipe.kind==='fir'){
      this.pass('fir',width,height,{3:input,5:this.temp,6:this.weights[key]},{axis:1,radius:recipe.radius});
      this.pass('fir',width,height,{3:this.temp,5:output,6:this.weights[key]},{axis:0,radius:recipe.radius});
    }else{
      let source=input;
      for(const radius of recipe.radii){
        this.pass('box',width,height,{3:source,5:this.temp},{axis:1,radius,mode:this.policy.blurChunkLength});
        this.pass('box',width,height,{3:this.temp,5:output},{axis:0,radius,mode:this.policy.blurChunkLength});source=output;
      }
    }
  }

  blurReduced(input,output,width,height,recipes,key){
    const {x,y}=recipes;
    if(x.kind!==y.kind)throw new Error('Incompatible reduced blur axes');
    if(x.kind==='fir'){
      this.pass('fir',width,height,{3:input,5:this.temp,6:this.weights['balanced-'+key+'-y']},{axis:1,radius:y.radius});
      this.pass('fir',width,height,{3:this.temp,5:output,6:this.weights['balanced-'+key+'-x']},{axis:0,radius:x.radius});
    }else{
      let source=input;
      for(let index=0;index<3;index++){
        this.pass('box',width,height,{3:source,5:this.temp},{axis:1,radius:y.radii[index],mode:this.policy.blurChunkLength});
        this.pass('box',width,height,{3:this.temp,5:output},{axis:0,radius:x.radii[index],mode:this.policy.blurChunkLength});source=output;
      }
    }
  }

  async process(input, options = {}) {
    const {width,height,original,material=null,materialPlan=null,projectedPlan=null,noise,transfer,
      sourceRevision=null,materialRevision=null}=input;
    const controls=(Array.isArray(input.controls)||ArrayBuffer.isView(input.controls)?Array.from(input.controls):CONTROL_KEYS.map(key=>input.controls[key])).map(f32);
    controls[3]=PhosphorPolicy.DRIVE;controls[4]=PhosphorPolicy.SOFTNESS;
    controls[6]=PhosphorPolicy.VARIATION;
    controls[2]=f32(phosphorSize(controls[2]));
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<2||height<2||width>2048||height>2048)throw new Error('Unsupported Phosphor image size');
    if(controls.length!==7||controls.some(value=>!Number.isFinite(value)))throw new Error('Invalid Phosphor controls');
    if(original.byteLength!==width*height*4||(material&&material.byteLength!==original.byteLength))throw new Error('Invalid Phosphor input');
    if(controls[0]>0&&!materialPlan&&!material)throw new Error('Missing Phosphor material preparation');
    if(controls[1]>0&&(!projectedPlan||this.optics===PhosphorOptics.LEGACY)&&width*height*4*(this.fieldBytes??16)>this.device.limits.maxStorageBufferBindingSize)throw new Error('Phosphor frame exceeds GPU storage limit');
    const g=geometry(width,height,controls[2]);
    const useProjected=controls[1]>0&&projectedPlan&&this.optics!==PhosphorOptics.LEGACY;
    const split=!!useProjected&&this.optics===PhosphorOptics.BALANCED;
    if(useProjected&&(projectedPlan.gains?.length!==4||projectedPlan.columns!==g.columns||projectedPlan.rows!==g.rows))throw new Error('Invalid projected Phosphor geometry');
    if(split){
      for(const [name,first]of [['core',0],['broad',2]]){
        const region=projectedPlan[name];
        if(!region||region.firstSpread!==first||region.spreadCount!==2||region.columns!==g.columns||region.rows!==g.rows||
          !Number.isInteger(region.width)||!Number.isInteger(region.height)||region.width<2||region.height<2||region.width>width||region.height>height||
          region.x.offsets.length!==12*(region.width+1)||region.y.offsets.length!==12*(region.height+1))throw new Error('Invalid balanced Phosphor region');
      }
      if(projectedPlan.core.width!==width||projectedPlan.core.height!==height||!projectedPlan.softness)throw new Error('Missing native Phosphor core or blur plan');
    }else if(useProjected&&(projectedPlan.x.offsets.length!==24*(width+1)||projectedPlan.y.offsets.length!==24*(height+1)))throw new Error('Invalid exact projected Phosphor plan');
    const key=[width,height,g.columns,g.rows,controls[1]>0,controls[5]>0,!!useProjected,this.optics,
      split?projectedPlan.broad.width:0,split?projectedPlan.broad.height:0].join(':');
    if(key!==this.geometryKey){
      const plan=phosphorPlan(width,height,controls,g,{includeLegacyApertures:controls[1]>0&&!useProjected});
      plan.files['linear.f32']=new Uint8Array(transfer.linear.buffer,transfer.linear.byteOffset,transfer.linear.byteLength);
      plan.files['encoded.f32']=new Uint8Array(transfer.encoded.buffer,transfer.encoded.byteOffset,transfer.encoded.byteLength);
      for(const name of ['envelope','fine','chroma']){const a=noise[name];plan.files['noise-'+name+'.f32']=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);}
      this.initialize(plan.manifest,plan.files,useProjected?projectedPlan:null);this.geometryKey=key;
    }else{
      this.manifest.controls=controls;
    }
    this.materialNeedsRaster=materialPlan!==this.materialSnapshot||this.materialSnapshotSize!==width+'x'+height||!this.materialBase;
    this.materialPlan=materialPlan;
    if(materialPlan&&controls[0]>0){
      const {nodes,offsets,indices,tileSize,tileColumns}=materialPlan;
      const tileRows=Math.ceil(height/tileSize),tileCount=tileColumns*tileRows;
      if(tileSize!==this.policy.materialTileSize||tileColumns!==Math.ceil(width/tileSize)||nodes.length%this.policy.nodeFloatStride||offsets.length!==tileCount+1||offsets[offsets.length-1]!==indices.length)
        throw new Error('Invalid Phosphor material plan');
      this.materialBase=this.buffer('materialBase',width*height*4);
      if(this.materialNeedsRaster){
        this.materialNodes=this.buffer('materialNodes',Math.max(64,nodes.byteLength),nodes.byteLength?nodes:null);
        this.materialOffsets=this.buffer('materialOffsets',offsets.byteLength,offsets);
        this.materialIndices=this.buffer('materialIndices',indices.byteLength,indices);
      }
      this.materialSnapshot=materialPlan;this.materialSnapshotSize=width+'x'+height;
    }else{
      for(const name of ['materialNodes','materialOffsets','materialIndices','materialBase']){this.buffers.get(name)?.destroy();this.buffers.delete(name);}
      this.materialSnapshot=null;this.materialSnapshotSize=null;this.materialBase=null;
    }
    // Revision tokens are an explicit caller promise that the corresponding
    // bytes are immutable until the token changes. Standalone callers without
    // tokens may keep mutating their typed arrays and always upload them.
    const frameSize=width+'x'+height;
    const upload=(buffer,bytes,revision,previous)=>{
      if(revision==null||!previous||previous.revision!==revision||previous.buffer!==buffer||previous.frameSize!==frameSize)
        this.device.queue.writeBuffer(buffer,0,bytes);
      return revision==null?null:{revision,buffer,frameSize};
    };
    this.sourceUpload=upload(this.raw,original,sourceRevision,this.sourceUpload);
    if(materialPlan&&controls[0]>0){
      // materialBlend replaces every byte, including alpha, before optics.
      // Its writes also invalidate any previously uploaded CPU material.
      this.materialUpload=null;
    }else{
      this.materialUpload=upload(this.material,material??original,material==null?sourceRevision:materialRevision,this.materialUpload);
    }
    this.allocatedBytes=[...this.buffers.values()].reduce((sum,buffer)=>sum+buffer.size,0);
    return this.render(options);
  }

  async render({readStages=false,waitForCompletion=false}={}) {
    const m=this.manifest,g=m.geometry,w=m.width,h=m.height,n=w*h,k=m.controls;
    const required=['outputTexture'];
    if(k[0]>0&&this.materialPlan)required.push('materialRaster','materialBlend');
    if(k[1]>0){
      if(this.projectedPlan){
        required.push('integrateProjected',...(this.split?['regionY','broadField','coreTone']:
          this.optics===PhosphorOptics.SEQUENTIAL?['projectedY','projectedX','toneProjected']:['projectedYAll','toneProjectedAll']));
      }else required.push('integrate','apertureY','apertureCropX','scale','fir','firAccumulate','box','accumulate','downsample','toneAmount');
      if(k[4]>0)required.push(...(this.split?['softPrepareReduced','softFinishReduced']:['softPrepare','softFinish']),'fir','box');
    }
    if(k[5]>0)required.push('noise');
    await this.preparePipelines(required);
    this.encoder=this.device.createCommandEncoder();this.passIndex=0;this.trace=[];const started=performance.now();
    if(k[0]>0&&this.materialPlan){
      if(this.materialNeedsRaster)this.pass('materialRaster',w,h,{6:this.lookup,9:this.materialBase,12:this.materialNodes,13:this.materialOffsets,14:this.materialIndices});
      this.pass('materialBlend',w,h,{1:this.raw,2:this.materialBase,6:this.lookup,9:this.material});
    }
    let output=this.material;
    if(k[1]>0){
      if(this.projectedPlan){
        this.pass('integrateProjected',g.columns,g.rows,{1:this.raw,2:this.material,6:this.lookup,7:this.footprints,16:this.projectedCells});
        if(this.split){
          const {core,broad}=this.projectedPlan,c=this.regionCsr;
          this.pass('regionY',g.columns,broad.height,{7:c.broad.y.offsets,8:c.broad.y.entries,15:this.projectedCells,16:this.broadY},{region:broad,layers:2*broad.spreadCount});
          this.pass('broadField',broad.width,broad.height,{7:c.broad.x.offsets,8:c.broad.x.entries,15:this.broadY,16:this.projectedY},{region:broad});
          this.pass('regionY',g.columns,h,{7:c.core.y.offsets,8:c.core.y.entries,15:this.projectedCells,16:this.projectedY},{region:core,layers:2*core.spreadCount});
          this.pass('coreTone',w,h,{2:this.material,6:this.lookup,7:c.core.x.offsets,8:c.core.x.entries,9:this.phosphorBytes,15:this.projectedY},{region:core});
        }else if(this.optics===PhosphorOptics.SEQUENTIAL){
        this.encoder.clearBuffer(this.projectedAccum);
        for(let spread=0;spread<4;spread++)for(const lobe of [0,1]){
          const gain=this.projectedPlan.gains[spread];
          this.pass('projectedY',g.columns,h,{7:this.projectedCsr.y.offsets,8:this.projectedCsr.y.entries,15:this.projectedCells,16:this.projectedY},{mode:spread,axis:lobe});
          this.pass('projectedX',w,h,{7:this.projectedCsr.x.offsets,8:this.projectedCsr.x.entries,15:this.projectedY,16:this.projectedAccum},{mode:spread,axis:lobe,gain});
        }
        this.pass('toneProjected',w,h,{2:this.material,6:this.lookup,9:this.phosphorBytes,15:this.projectedAccum});
        }else{
          this.pass('projectedYAll',g.columns,h,{7:this.projectedCsr.y.offsets,8:this.projectedCsr.y.entries,15:this.projectedCells,16:this.projectedY},{layers:8});
          this.pass('toneProjectedAll',w,h,{2:this.material,6:this.lookup,7:this.projectedCsr.x.offsets,8:this.projectedCsr.x.entries,9:this.phosphorBytes,15:this.projectedY});
        }
        output=this.phosphorBytes;
      }else{
      this.pass('integrate',g.columns,g.rows,{1:this.raw,2:this.material,5:this.cells,6:this.lookup,7:this.footprints});
      for(const mode of [0,1]){
        this.pass('apertureY',g.columns,g.paddedHeight,{3:this.cells,5:this.yScratch,7:this.csr.y.offsets,8:this.csr.y.entries},{mode});
        this.pass('apertureCropX',w*2,h*2,{3:this.yScratch,5:this.core,7:this.csr.x.offsets,8:this.csr.x.entries},{mode,inputWidth:g.paddedWidth,inputHeight:g.paddedHeight});
      }
      this.pass('scale',w*2,h*2,{3:this.core,5:this.accum},{gain:.82});
      if(m.blurRecipes.tight2x.kind==='fir'){
        this.pass('fir',w*2,h*2,{3:this.core,5:this.temp,6:this.weights.tight2x},{axis:1,radius:m.blurRecipes.tight2x.radius});
        this.pass('firAccumulate',w*2,h*2,{3:this.temp,5:this.accum,6:this.weights.tight2x},{axis:0,radius:m.blurRecipes.tight2x.radius,gain:.78});
      }else{
        this.blurRecipe(this.core,this.tightBlur,w*2,h*2,m.blurRecipes.tight2x,'tight2x');
        this.pass('accumulate',w*2,h*2,{3:this.tightBlur,5:this.accum},{gain:.78});
      }
      const reduced=g.reducedBroad;
      if(reduced){
        this.pass('downsample',w,h,{3:this.core,5:this.nativeCore},{inputWidth:w*2,inputHeight:h*2});
        this.encoder.clearBuffer(this.nativeFar);
        this.trace.push({kind:'clear',buffer:this.nativeFar.label});
      }
      for(const [key,gain]of [[reduced?'broad1Native':'broad1_2x',.46],[reduced?'broad2Native':'broad2_2x',.18]]){
        const ww=reduced?w:w*2,hh=reduced?h:h*2;
        this.blurRecipe(reduced?this.nativeCore:this.core,this.nativeBlur,ww,hh,m.blurRecipes[key],key);
        let field=this.nativeBlur;
        if(reduced){
          this.pass('fir',w,h,{3:field,5:this.temp,6:this.weights.reconstruct},{axis:1,radius:1});
          this.pass('fir',w,h,{3:this.temp,5:this.nativeBlur,6:this.weights.reconstruct},{axis:0,radius:1});field=this.nativeBlur;
        }
        this.pass('accumulate',ww,hh,{3:field,5:reduced?this.nativeFar:this.accum},{gain});
      }
      this.pass('toneAmount',w,h,{2:this.material,3:this.accum,4:this.nativeFar,6:this.lookup,9:this.phosphorBytes},{mode:reduced?1:0,inputWidth:w*2,inputHeight:h*2});output=this.phosphorBytes;
    }
    }
    if(k[1]>0&&k[4]>0){
      if(this.split){
        const {width:ww,height:hh}=this.projectedPlan.broad;
        this.pass('softPrepareReduced',ww,hh,{2:output,5:this.softLinear,6:this.lookup});
        this.blurReduced(this.softLinear,this.softTight,ww,hh,this.softRecipes.tight,'tight');
        this.blurReduced(this.softLinear,this.softFar,ww,hh,this.softRecipes.broad,'broad');
        this.pass('softFinishReduced',w,h,{1:this.raw,2:output,4:this.softTight,6:this.lookup,9:this.softBytes,10:this.softFar});
      }else{
        this.pass('softPrepare',w,h,{1:this.raw,2:output,5:this.softLinear,6:this.lookup});
        this.blurRecipe(this.softLinear,this.softTight,w,h,m.blurRecipes.softTight,'softTight');
        this.blurRecipe(this.softLinear,this.softFar,w,h,m.blurRecipes.softBroad,'softBroad');
        this.pass('softFinish',w,h,{2:output,3:this.softLinear,4:this.softTight,6:this.lookup,9:this.softBytes,10:this.softFar});
      }
      output=this.softBytes;
    }
    if(k[5]>0){this.pass('noise',w,h,{2:output,6:this.noise,9:this.finalBytes});output=this.finalBytes;}
    this.pass('outputTexture',w,h,{2:output,11:this.outputTexture});
    const encodeMs=performance.now()-started;this.device.queue.submit([this.encoder.finish()]);
    if(waitForCompletion||readStages)await this.device.queue.onSubmittedWorkDone();const totalMs=performance.now()-started;
    const result={output,texture:this.outputTexture,encodeMs,totalMs,passes:this.passIndex,allocatedBytes:this.allocatedBytes,fieldBytes:this.fieldBytes??16,optics:k[1]>0?(this.projectedPlan?this.optics:PhosphorOptics.LEGACY):PhosphorOptics.OFF};
    this.lastOptics=result.optics;
    if(readStages){result.material=await this.read(this.material,n*4);result.phosphor=await this.read(k[1]>0?this.phosphorBytes:this.material,n*4);result.soft=await this.read(k[1]>0?this.softBytes:this.material,n*4);result.final=await this.read(output,n*4);}
    return result;
  }

  async read(buffer,size){const target=this.device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});const encoder=this.device.createCommandEncoder();encoder.copyBufferToBuffer(buffer,0,target,0,size);this.device.queue.submit([encoder.finish()]);await target.mapAsync(GPUMapMode.READ);const bytes=new Uint8Array(target.getMappedRange()).slice();target.unmap();target.destroy();return bytes;}
  reset(){
    this.outputTexture?.destroy();this.outputTexture=null;
    for(const buffer of this.buffers.values())buffer.destroy();this.buffers.clear();
    this.projectedPlan=null;this.lookup=null;this.noise=null;this.noiseSize=null;this.geometryKey=null;
    this.split=false;this.regionCsr=null;this.softRecipes=null;this.broadY=null;
    this.materialPlan=null;this.materialSnapshot=null;this.materialSnapshotSize=null;this.materialBase=null;
    this.sourceUpload=null;this.materialUpload=null;
    this.allocatedBytes=0;
  }
  destroy(){this.reset();for(const buffer of this.uniforms)buffer.destroy();}
}
