import { loadAsset } from "./startup-support.js";
import { rasterBloomSnapshot } from "./model.js";

// One serialized current-frame renderer owns this cache and submits the command
// before another frame changes its uniform snapshot. All source textures are read-only.
export class RasterBloomGpu {
  static async create(device, linear) {
    const code = await loadAsset(new URL("../shaders/raster-bloom.wgsl", import.meta.url), "text");
    const module = device.createShaderModule({ label: "Raster Bloom", code });
    const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === "error");
    if (errors.length) throw Error(errors.map(message => `Raster Bloom WGSL ${message.lineNum}:${message.linePos} ${message.message}`).join("\n"));
    const renderer = new RasterBloomGpu(device, linear);
    renderer.pipelines = Object.fromEntries(await Promise.all(
      ["prepare", "ideal", "capture"].map(async entryPoint => [entryPoint,
        await device.createComputePipelineAsync({ label: "Raster Bloom/" + entryPoint,
          layout: "auto", compute: { module, entryPoint } }),
      ])));
    return renderer;
  }

  constructor(device, linear) {
    this.device = device;
    this.linear = linear;
    this.images = [];
    this.groups = new WeakMap();
    this.parameters = new ArrayBuffer(32);
    this.words = new Uint32Array(this.parameters);
    this.floats = new Float32Array(this.parameters);
    this.gainPreparations = 0;
  }

  reset() {
    this.images.forEach(texture => texture.destroy());
    this.images = [];
    this.output = null;
    this.gain = null;
    this.ideal = null;
    this.prepareGroup = null;
    this.groups = new WeakMap();
    this.uniformKey = null;
    this.gainKey = null;
    this.pendingGain = null;
  }

  destroy() {
    this.reset();
    this.uniform?.destroy();
    this.uniform = null;
  }

  texture(width, height, format) {
    const texture = this.device.createTexture({ label: "Raster Bloom/" + format,
      size: [width, height], format,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    this.images.push(texture);
    return texture;
  }

  allocate(input) {
    if (this.output?.width === input.width && this.output?.height === input.height) return;
    this.reset();
    this.gain = this.texture(input.width, input.height, "rgba16float");
    this.ideal = this.texture(input.width, input.height, "rgba16float");
    this.output = this.texture(input.width, input.height, "rgba8unorm");
    this.uniform ??= this.device.createBuffer({ label: "Raster Bloom/parameters", size: this.parameters.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.prepareGroup = this.group("prepare", [[1, this.gain.createView()]]);
  }

  group(name, resources) {
    const entries = [{ binding: 0, resource: { buffer: this.uniform } },
      ...resources.map(([binding, resource]) => ({ binding, resource }))];
    return this.device.createBindGroup({ layout: this.pipelines[name].getBindGroupLayout(0), entries });
  }

  pass(encoder, name, group) {
    const pass = encoder.beginComputePass({ label: "Raster Bloom/" + name });
    pass.setPipeline(this.pipelines[name]);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.output.width / 8), Math.ceil(this.output.height / 8));
    pass.end();
  }

  encode(encoder, input, settings) {
    const controls = Object.freeze(Object.fromEntries(Object.entries(rasterBloomSnapshot(settings))
      .map(([key, value]) => [key, Math.fround(value)])));
    // Exact disabled path: no scratch, uniforms, groups or GPU commands.
    if (controls.rasterBloom === 0) return input;
    this.allocate(input);
    const key = [controls.rasterBloom, controls.rasterMoire, controls.rasterCells].join(":");
    if (key !== this.uniformKey) {
      this.words.set([input.width, input.height, 0, 0]);
      this.floats.set([controls.rasterBloom, controls.rasterMoire, controls.rasterCells, 0], 4);
      this.device.queue.writeBuffer(this.uniform, 0, this.parameters);
      this.uniformKey = key;
    }
    let groups = this.groups.get(input);
    if (!groups) {
      groups = {
        ideal: this.group("ideal", [[2, input.createView()], [3, { buffer: this.linear }],
          [4, this.gain.createView()], [5, this.ideal.createView()]]),
        capture: this.group("capture", [[2, input.createView()], [6, this.ideal.createView()], [7, this.output.createView()]]),
      };
      this.groups.set(input, groups);
    }
    // Strength and camera moiré affect only runtime uniforms; the emitter field
    // is independent of source pixels and is retained for every moving frame.
    if (this.gainKey !== controls.rasterCells) {
      this.pass(encoder, "prepare", this.prepareGroup);
      this.pendingGain = Object.freeze({ encoder, cells: controls.rasterCells });
      this.gainPreparations += 1;
    }
    this.pass(encoder, "ideal", groups.ideal);
    this.pass(encoder, "capture", groups.capture);
    return this.output;
  }

  // An encoder may be abandoned if a later effect fails. Only submitted gain
  // work can satisfy the cache; a new encoder repeats any uncommitted prepare.
  didSubmit(encoder) {
    if (this.pendingGain?.encoder !== encoder) return;
    this.gainKey = this.pendingGain.cells;
    this.pendingGain = null;
  }

  get allocatedBytes() {
    return this.images.reduce((sum, texture) => sum + texture.width * texture.height *
      (texture.format === "rgba16float" ? 8 : 4), 0) + (this.uniform?.size ?? 0);
  }
}
