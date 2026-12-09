// Raster Bloom: shared/raster-bloom-policy.json. Upright encoded-RGB input.
struct Parameters { geometry: vec4<u32>, controls: vec4<f32> }
@group(0) @binding(0) var<uniform> p: Parameters;
const PI = 3.14159265358979323846;
fn project(camera: vec2<f32>) -> vec2<f32> {
  let size = vec2<f32>(p.geometry.xy);
  let halfShort = f32(min(p.geometry.x, p.geometry.y)) * 0.5;
  let xy = (camera - size * 0.5) / halfShort;
  let radial = 1.0 + 0.008 * dot(xy, xy);
  let denominator = max(0.0001, 1.0 + 0.006 * xy.x - 0.004 * xy.y);
  return vec2<f32>((xy.x * radial + 0.004 * xy.y) / denominator,
    xy.y * radial / denominator) * halfShort + size * 0.5 - vec2<f32>(0.5);
}
fn sinc(x: f32) -> f32 {
  if (abs(x) < 0.00001) { return 1.0; }
  return sin(x) / x;
}
@group(0) @binding(1) var gainOut: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn prepare(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.geometry.x || id.y >= p.geometry.y) { return; }
  let camera = vec2<f32>(id.xy) + vec2<f32>(0.5);
  let scale = f32(min(p.geometry.x, p.geometry.y)) / 720.0;
  let pitch = 2.06 * scale;
  let phase = (project(camera).x + 0.5) / pitch;
  let fx = (project(camera + vec2<f32>(0.5, 0.0)).x - project(camera - vec2<f32>(0.5, 0.0)).x) / pitch;
  let fy = (project(camera + vec2<f32>(0.0, 0.5)).x - project(camera - vec2<f32>(0.0, 0.5)).x) / pitch;
  let optical = 0.33 * scale;
  var gain = vec3<f32>(1.0);
  for (var n = 1u; n <= 3u; n += 1u) {
    let nf = f32(n);
    let coefficient = exp(-2.0 * PI * PI * 0.105 * 0.105 * nf * nf)
      * exp(-2.0 * PI * PI * optical * optical * nf * nf * (fx * fx + fy * fy))
      * sinc(PI * nf * fx) * sinc(PI * nf * fy);
    gain += 1.1 * coefficient * cos(2.0 * PI * nf
      * (vec3<f32>(phase) - vec3<f32>(1.0 / 6.0, 0.5, 5.0 / 6.0)));
  }
  let beamPitch = 2.4 * scale;
  let beamPhase = (project(camera).y + 0.5) / beamPitch;
  let bx = (project(camera + vec2<f32>(0.5, 0.0)).y - project(camera - vec2<f32>(0.5, 0.0)).y) / beamPitch;
  let by = (project(camera + vec2<f32>(0.0, 0.5)).y - project(camera - vec2<f32>(0.0, 0.5)).y) / beamPitch;
  var beam = 1.0;
  for (var n = 1u; n <= 3u; n += 1u) {
    let nf = f32(n);
    let coefficient = exp(-2.0 * PI * PI * 0.18 * 0.18 * nf * nf)
      * exp(-2.0 * PI * PI * optical * optical * nf * nf * (bx * bx + by * by))
      * sinc(PI * nf * bx) * sinc(PI * nf * by);
    beam += 2.0 * p.controls.z * coefficient * cos(2.0 * PI * nf * (beamPhase - 0.5));
  }
  textureStore(gainOut, vec2<i32>(id.xy), vec4<f32>(gain * beam, 1.0));
}
@group(0) @binding(2) var source: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> transfer: array<f32>;
@group(0) @binding(4) var gainIn: texture_2d<f32>;
@group(0) @binding(5) var idealOut: texture_storage_2d<rgba16float, write>;
fn sourceLinear(pixel: vec2<i32>) -> vec3<f32> {
  let xy = clamp(pixel, vec2<i32>(0), vec2<i32>(p.geometry.xy) - vec2<i32>(1));
  let bytes = vec3<u32>(round(textureLoad(source, xy, 0).rgb * 255.0));
  return vec3<f32>(transfer[bytes.r], transfer[bytes.g], transfer[bytes.b]);
}
fn sampleSource(camera: vec2<f32>) -> vec3<f32> {
  let q = clamp(project(camera), vec2<f32>(0.0), vec2<f32>(p.geometry.xy) - vec2<f32>(1.0));
  let lo = vec2<i32>(floor(q));
  let f = fract(q);
  let top = mix(sourceLinear(lo), sourceLinear(lo + vec2<i32>(1, 0)), f.x);
  let bottom = mix(sourceLinear(lo + vec2<i32>(0, 1)), sourceLinear(lo + vec2<i32>(1, 1)), f.x);
  return mix(top, bottom, f.y);
}
@compute @workgroup_size(8, 8)
fn ideal(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.geometry.x || id.y >= p.geometry.y) { return; }
  let camera = vec2<f32>(id.xy) + vec2<f32>(0.5);
  let optical = 0.33 * f32(min(p.geometry.x, p.geometry.y)) / 720.0;
  let d = sqrt(optical * optical + 1.0 / 12.0);
  let color = (sampleSource(camera + vec2<f32>(-d, -d))
    + sampleSource(camera + vec2<f32>(d, -d))
    + sampleSource(camera + vec2<f32>(-d, d))
    + sampleSource(camera + vec2<f32>(d, d))) * 0.25;
  textureStore(idealOut, vec2<i32>(id.xy), vec4<f32>(color * textureLoad(gainIn, vec2<i32>(id.xy), 0).rgb, 1.0));
}
@group(0) @binding(6) var idealIn: texture_2d<f32>;
@group(0) @binding(7) var output: texture_storage_2d<rgba8unorm, write>;
fn mirrored(v: i32, n: i32) -> i32 {
  if (n <= 1) { return 0; }
  if (v < 0) { return -v; }
  if (v >= n) { return 2 * n - 2 - v; }
  return v;
}
fn sensorMask(xy: vec2<i32>) -> vec3<f32> {
  if ((xy.x & 1) == 0 && (xy.y & 1) == 0) { return vec3<f32>(1.0, 0.0, 0.0); }
  if ((xy.x & 1) == 1 && (xy.y & 1) == 1) { return vec3<f32>(0.0, 0.0, 1.0); }
  return vec3<f32>(0.0, 1.0, 0.0);
}
fn encoded(v: vec3<f32>) -> vec3<f32> {
  let rgb = clamp(v, vec3<f32>(0.0), vec3<f32>(1.0));
  return select(1.055 * pow(rgb, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055),
    12.92 * rgb, rgb <= vec3<f32>(0.0031308));
}
@compute @workgroup_size(8, 8)
fn capture(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.geometry.x || id.y >= p.geometry.y) { return; }
  var numerator = vec3<f32>(0.0);
  var denominator = vec3<f32>(0.0);
  for (var oy = -1; oy <= 1; oy += 1) {
    for (var ox = -1; ox <= 1; ox += 1) {
      let xy = vec2<i32>(mirrored(i32(id.x) + ox, i32(p.geometry.x)), mirrored(i32(id.y) + oy, i32(p.geometry.y)));
      let rb = f32(select(1, 2, ox == 0) * select(1, 2, oy == 0));
      var green = 0.0;
      if (ox == 0 && oy == 0) { green = 4.0; }
      else if (ox == 0 || oy == 0) { green = 1.0; }
      let weights = vec3<f32>(rb, green, rb) * sensorMask(xy);
      numerator += textureLoad(idealIn, xy, 0).rgb * weights;
      denominator += weights;
    }
  }
  let original = textureLoad(idealIn, vec2<i32>(id.xy), 0).rgb;
  let reconstructed = select(original, numerator / max(denominator, vec3<f32>(1.0)), denominator > vec3<f32>(0.0));
  let color = encoded(mix(original, reconstructed, p.controls.y));
  let dry = textureLoad(source, vec2<i32>(id.xy), 0).rgb;
  textureStore(output, vec2<i32>(id.xy), vec4<f32>(mix(dry, color, p.controls.x), 1.0));
}
