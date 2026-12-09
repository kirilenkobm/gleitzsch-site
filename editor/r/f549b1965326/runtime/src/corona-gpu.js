import { loadAsset } from "./startup-support.js";

const finite = (value, fallback) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;

// Current-frame GPU operation. The serialized renderer owns the encoder and
// submits it before another frame updates this instance's uniform buffer.
export class CoronaGpu {
  static async create(device) {
    const code = await loadAsset(new URL("../shaders/corona.wgsl", import.meta.url), "text");
    const module = device.createShaderModule({ label: "Corona", code });
    const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === "error");
    if (errors.length) throw Error(errors.map(message => `Corona WGSL ${message.lineNum}:${message.linePos} ${message.message}`).join("\n"));
    const renderer = new CoronaGpu(device);
    renderer.pipelines = Object.fromEntries(await Promise.all(
      ["mask", "horizontal", "vertical", "compose"].map(async entryPoint => [entryPoint,
        await device.createComputePipelineAsync({ label: "Corona/" + entryPoint,
          layout: "auto", compute: { module, entryPoint } }),
      ])));
    return renderer;
  }

  constructor(device) {
    this.device = device;
    this.images = [];
    this.groups = new WeakMap();
    this.parameters = new ArrayBuffer(48);
    this.floats = new Float32Array(this.parameters);
    this.words = new Uint32Array(this.parameters);
  }

  reset() {
    this.images.forEach(texture => texture.destroy());
    this.images = [];
    this.output = null;
    this.groups = new WeakMap();
    this.uniformKey = null;
  }

  destroy() {
    this.reset();
    this.uniform?.destroy();
    this.uniform = null;
  }

  texture(width, height, format) {
    const texture = this.device.createTexture({ label: "Corona/" + format,
      size: [width, height], format,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    this.images.push(texture);
    return texture;
  }

  allocate(input) {
    if (this.output?.width === input.width && this.output?.height === input.height) return;
    this.reset();
    const ratio = Math.min(1, 360 / Math.min(input.width, input.height));
    const width = Math.max(1, Math.floor(input.width * ratio));
    const height = Math.max(1, Math.floor(input.height * ratio));
    this.mask = this.texture(width, height, "rgba16float");
    this.horizontal = this.texture(width, height, "rgba16float");
    this.field = this.texture(width, height, "rgba16float");
    this.output = this.texture(input.width, input.height, "rgba8unorm");
    this.uniform ??= this.device.createBuffer({ label: "Corona/parameters", size: this.parameters.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampling ??= this.device.createSampler({ minFilter: "linear", magFilter: "linear" });
    this.intermediateGroups = {
      horizontal: this.group("horizontal", this.mask, null, this.horizontal),
      vertical: this.group("vertical", this.horizontal, null, this.field),
    };
  }

  group(name, input, field, target) {
    const entries = [{ binding: 0, resource: input.createView() },
      { binding: 4, resource: { buffer: this.uniform } }];
    if (name === "compose") {
      entries.push({ binding: 1, resource: field.createView() },
        { binding: 3, resource: target.createView() });
    } else entries.push({ binding: 2, resource: target.createView() });
    entries.push({ binding: 5, resource: this.sampling });
    return this.device.createBindGroup({ layout: this.pipelines[name].getBindGroupLayout(0), entries });
  }

  pass(encoder, name, group, target) {
    const pass = encoder.beginComputePass({ label: "Corona/" + name });
    pass.setPipeline(this.pipelines[name]);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(target.width / 8), Math.ceil(target.height / 8));
    pass.end();
  }

  encode(encoder, input, settings, time = 0) {
    const amount = finite(settings.corona, 0);
    // The disabled path returns the exact existing texture before any scratch
    // texture, buffer, sampler, bind group, uniform write or GPU pass is made.
    if (amount === 0) return input;
    this.allocate(input);
    const threshold = finite(settings.coronaThreshold, 0.46);
    const breakup = finite(settings.coronaBreakup, 0.5);
    const frame = Math.floor(Math.max(0, Number.isFinite(time) ? time : 0) * 20) % 60;
    const key = [amount, threshold, breakup, frame].join(":");
    if (key !== this.uniformKey) {
      this.floats.set([amount, threshold, breakup, 0, input.width, input.height,
        this.mask.width, this.mask.height]);
      this.words.set([frame, 1337, 0, 0], 8);
      this.device.queue.writeBuffer(this.uniform, 0, this.parameters);
      this.uniformKey = key;
    }
    let groups = this.groups.get(input);
    if (!groups) {
      groups = { mask: this.group("mask", input, null, this.mask),
        compose: this.group("compose", input, this.field, this.output) };
      this.groups.set(input, groups);
    }
    this.pass(encoder, "mask", groups.mask, this.mask);
    this.pass(encoder, "horizontal", this.intermediateGroups.horizontal, this.horizontal);
    this.pass(encoder, "vertical", this.intermediateGroups.vertical, this.field);
    this.pass(encoder, "compose", groups.compose, this.output);
    return this.output;
  }

  get allocatedBytes() {
    return this.images.reduce((sum, texture) => sum + texture.width * texture.height *
      (texture.format === "rgba16float" ? 8 : 4), 0) + (this.uniform?.size ?? 0);
  }
}
