// Bounded cross-platform Corona policy: shared/corona-policy.json and
// docs/CORONA_GPU_SPEC.md. All rows/lengths are in upright display geometry.
struct Parameters { controls: vec4<f32>, sizes: vec4<f32>, state: vec4<u32> }
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var diffuse: texture_2d<f32>;
@group(0) @binding(2) var fieldResult: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var output: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var<uniform> p: Parameters;
@group(0) @binding(5) var sampling: sampler;

fn toLinear(rgb: vec3<f32>) -> vec3<f32> {
  return select(pow((rgb + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4)), rgb / 12.92,
    rgb <= vec3<f32>(0.04045));
}
fn encoded(value: vec3<f32>) -> vec3<f32> {
  let rgb = max(value, vec3<f32>(0));
  return select(1.055 * pow(rgb, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055), rgb * 12.92,
    rgb <= vec3<f32>(0.0031308));
}
fn brightness(rgb: vec3<f32>) -> f32 {
  return 0.8 * dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)) + 0.2 * max(rgb.r, max(rgb.g, rgb.b));
}
fn gate(b: f32) -> f32 {
  if (p.controls.y >= 0.9999) { return 0.0; }
  return smoothstep(p.controls.y, min(1.0, p.controls.y + 0.16), b);
}
fn light(rgb: vec3<f32>) -> f32 {
  let linear = toLinear(rgb);
  return max(linear.r, max(linear.g, linear.b)) * gate(brightness(rgb));
}
fn sampleSource(uv: vec2<f32>) -> vec3<f32> {
  return textureSampleLevel(source, sampling, uv, 0.0).rgb;
}
fn zeroSample(image: texture_2d<f32>, uv: vec2<f32>) -> vec2<f32> {
  let size = vec2<f32>(textureDimensions(image));
  let pixel = uv * size - vec2<f32>(0.5);
  let coverage = clamp(min(pixel + vec2<f32>(1), size - pixel), vec2<f32>(0), vec2<f32>(1));
  return textureSampleLevel(image, sampling, uv, 0.0).rg * coverage.x * coverage.y;
}
fn hash32(value: u32) -> u32 {
  var n = value;
  n ^= n >> 16u; n *= 0x7feb352du; n ^= n >> 15u;
  n *= 0x846ca68bu; return n ^ (n >> 16u);
}
fn noise(x: i32, y: i32, stream: u32) -> f32 {
  let key = (bitcast<u32>(x) * 0x1f123bb5u) ^ (bitcast<u32>(y) * 0x5f356495u) ^
    (p.state.x * 0x9e3779b9u) ^ p.state.y ^ stream;
  return f32(hash32(key) & 65535u) / 32767.5 - 1.0;
}
fn coefficients() -> vec4<f32> {
  let mid = vec4<f32>(0.38, 0.14, 0.10, 0.027);
  let high = vec4<f32>(0.58, 0.22, 0.17, 0.046);
  if (p.controls.z <= 0.5) { return mid * (p.controls.z * 2.0); }
  return mix(mid, high, p.controls.z * 2.0 - 1.0);
}
fn lumaCoefficient() -> f32 {
  if (p.controls.z <= 0.5) { return 0.005 * (p.controls.z * 2.0); }
  return mix(0.005, 0.008, p.controls.z * 2.0 - 1.0);
}
fn palette(position: f32) -> vec3<f32> {
  let points = array<f32, 7>(0.0, 0.19, 0.36, 0.55, 0.72, 0.88, 1.0);
  let colors = array<vec3<f32>, 7>(vec3<f32>(0.30, 0.015, 0.60), vec3<f32>(0.84, 0.025, 0.76),
    vec3<f32>(0.06, 0.10, 1.0), vec3<f32>(0.015, 0.82, 0.96), vec3<f32>(0.15, 1.0, 0.48),
    vec3<f32>(0.76, 1.0, 0.12), vec3<f32>(0.94, 1.0, 0.65));
  for (var i = 0u; i < 6u; i++) {
    if (position <= points[i + 1u]) {
      return mix(colors[i], colors[i + 1u], (position - points[i]) / (points[i + 1u] - points[i]));
    }
  }
  return colors[6];
}

@compute @workgroup_size(8, 8)
fn mask(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(fieldResult);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2<f32>(id.xy) + vec2<f32>(0.5)) / vec2<f32>(size);
  let offset = vec2<f32>(0.25) / vec2<f32>(size);
  let selected = (light(sampleSource(uv + offset)) + light(sampleSource(uv - offset)) +
    light(sampleSource(uv + vec2<f32>(offset.x, -offset.y))) +
    light(sampleSource(uv + vec2<f32>(-offset.x, offset.y)))) * 0.25;
  textureStore(fieldResult, id.xy, vec4<f32>(selected, 0, 0, 1));
}

@compute @workgroup_size(8, 8)
fn horizontal(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(fieldResult);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2<f32>(id.xy) + vec2<f32>(0.5)) / vec2<f32>(size);
  let scale = min(p.sizes.x, p.sizes.y) / 720.0;
  let step = vec2<f32>(2.8 * scale / (1.5 * p.sizes.x), 0);
  let weights = array<f32, 5>(0.2041637, 0.1801738, 0.1238315, 0.0662822, 0.0276306);
  var halo = zeroSample(source, uv).r * weights[0];
  for (var i = 1u; i <= 4u; i++) {
    halo += weights[i] * (zeroSample(source, uv + step * f32(i)).r + zeroSample(source, uv - step * f32(i)).r);
  }
  var tail = 0.0;
  var total = 0.0;
  for (var i = 0u; i < 12u; i++) {
    let t = (f32(i) + 0.5) * 3.0 / 12.0;
    let weight = exp(-t);
    tail += zeroSample(source, uv - vec2<f32>(t * 8.5 * scale / p.sizes.x, 0)).r * weight;
    total += weight;
  }
  textureStore(fieldResult, id.xy, vec4<f32>(halo, tail / total, 0, 1));
}

@compute @workgroup_size(8, 8)
fn vertical(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(fieldResult);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2<f32>(id.xy) + vec2<f32>(0.5)) / vec2<f32>(size);
  let scale = min(p.sizes.x, p.sizes.y) / 720.0;
  let step = vec2<f32>(0, 2.8 * scale / (1.5 * p.sizes.y));
  let weights = array<f32, 5>(0.2041637, 0.1801738, 0.1238315, 0.0662822, 0.0276306);
  let center = zeroSample(source, uv);
  var halo = center.r * weights[0];
  for (var i = 1u; i <= 4u; i++) {
    halo += weights[i] * (zeroSample(source, uv + step * f32(i)).r + zeroSample(source, uv - step * f32(i)).r);
  }
  textureStore(fieldResult, id.xy, vec4<f32>(halo, center.g, 0, 1));
}

@compute @workgroup_size(8, 8)
fn compose(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(output);
  if (any(id.xy >= size)) { return; }
  let scale = min(p.sizes.x, p.sizes.y) / 720.0;
  let pixel = vec2<f32>(id.xy) + vec2<f32>(0.5);
  let uv = pixel / p.sizes.xy;
  // Integer cell ownership avoids backend-dependent division rounding at exact
  // row/parcel boundaries (notably the center row of odd-sized frames).
  let minEdge = u32(min(p.sizes.x, p.sizes.y));
  let row = i32(((2u * id.y + 1u) * 360u) / minEdge);
  let rows = clamp((0.15 * noise(0, row - 1, 11u) + 0.7 * noise(0, row, 11u) +
    0.15 * noise(0, row + 1, 11u)) * 2.36, -2.0, 2.0);
  let nx = (2u * id.x + 1u) * 90u;
  let ix = i32(nx / minEdge);
  let fraction = f32(nx % minEdge) / f32(minEdge);
  let parcels = clamp(mix(noise(ix, row, 31u), noise(ix + 1, row, 31u),
    smoothstep(0.0, 1.0, fraction)) * 2.1, -2.0, 2.0);
  let c = coefficients();
  let rgb = sampleSource(uv);
  let warpedUV = uv - vec2<f32>(rows * c.x * scale / p.sizes.x, 0);
  let warped = sampleSource(warpedUV);
  let b = brightness(warped);
  let g = gate(b);
  let l = light(warped);
  let field = zeroSample(diffuse, warpedUV);
  let offset = vec2<f32>(0.4 * scale / p.sizes.x, 0);
  let redField = zeroSample(diffuse, warpedUV - offset);
  let blueField = zeroSample(diffuse, warpedUV + offset);
  let energy = 0.82 * vec3<f32>(light(sampleSource(warpedUV - offset)), l,
    light(sampleSource(warpedUV + offset))) +
    0.09 * vec3<f32>(redField.r, field.r, blueField.r) +
    0.09 * vec3<f32>(redField.g, field.g, blueField.g);
  let nearX = vec2<f32>(0.65 * scale / p.sizes.x, 0);
  let nearY = vec2<f32>(0, 0.65 * scale / p.sizes.y);
  let a = sampleSource(warpedUV + nearX);
  let d = sampleSource(warpedUV - nearX);
  let e = sampleSource(warpedUV + nearY);
  let f = sampleSource(warpedUV - nearY);
  let local = (2.0 * l + light(a) + light(d) + light(e) + light(f)) / 6.0;
  let falloff = (local - field.r) / (local + field.r + 0.03);
  let localBrightness = (2.0 * b + brightness(a) + brightness(d) + brightness(e) + brightness(f)) / 6.0;
  let cp = clamp((b - p.controls.y) / max(0.0001, 1.0 - p.controls.y), 0.0, 1.0);
  let hp = clamp(sqrt(max(energy.g, 0.0)) * 0.75, 0.0, 1.0);
  let position = clamp((0.12 + 0.65 * cp + 0.15 * falloff) * g + hp * (1.0 - g) +
    rows * c.y + parcels * c.z, 0.0, 1.0);
  let lineGain = clamp(0.84 + (rows * 0.09 + parcels * 0.08) * min(1.0, p.controls.z * 2.0), 0.45, 1.02);
  let luminous = toLinear(palette(position)) * energy * lineGain;
  var signal = clamp(encoded(toLinear(warped) * (1.0 - p.controls.x * g) + p.controls.x * luminous),
    vec3<f32>(0), vec3<f32>(1));
  let activity = smoothstep(0.0, 0.012, localBrightness);
  let level = activity * (0.25 + 0.75 * sqrt(max(b, 0.0)));
  let theta = (noise(0, row, 73u) + 1.0) * 3.141592653589793 + parcels * 0.19;
  let chroma = vec3<f32>(cos(theta), cos(theta - 2.1), cos(theta + 2.1));
  let carrier = 0.7 * parcels + 0.4 * clamp(noise(0, row, 97u) * 2.1, -1.5, 1.5);
  signal += p.controls.x * level * carrier * (c.w * chroma + vec3<f32>(lumaCoefficient()));
  signal = clamp(signal + (rgb - warped) * (1.0 - p.controls.x), vec3<f32>(0), vec3<f32>(1));
  textureStore(output, id.xy, vec4<f32>(signal, 1));
}
