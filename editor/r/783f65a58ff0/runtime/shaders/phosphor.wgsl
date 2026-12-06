struct Params {
  size: vec4<u32>,
  image: vec4<u32>,
  action: vec4<u32>,
  control: vec4<f32>,
  extra: vec4<f32>,
  coefficient: vec4<f32>,
};
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> original: array<u32>;
@group(0) @binding(2) var<storage, read> encodedInput: array<u32>;
@group(0) @binding(3) var<storage, read> a: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> result: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read> data: array<f32>;
@group(0) @binding(7) var<storage, read> offsets: array<u32>;
@group(0) @binding(8) var<storage, read> responses: array<vec2<u32>>;
@group(0) @binding(9) var<storage, read_write> encodedResult: array<u32>;
@group(0) @binding(10) var<storage, read> c: array<vec4<f32>>;

fn bytes(v: u32) -> vec4<f32> {
  return vec4<f32>(f32(v & 255u), f32((v >> 8u) & 255u), f32((v >> 16u) & 255u), f32(v >> 24u));
}
fn light(v: vec3<f32>) -> f32 {
  return (v.r * 0.2126 + v.g * 0.7152) + v.b * 0.0722;
}
fn ramp(low: f32, high: f32, value: f32) -> f32 {
  let t = clamp((value - low) / (high - low), 0.0, 1.0);
  return (t * t) * (3.0 - 2.0 * t);
}
fn decoded(v: u32) -> vec3<f32> {
  return vec3<f32>(data[v & 255u], data[(v >> 8u) & 255u], data[(v >> 16u) & 255u]);
}
fn encoded(v: f32) -> f32 {
  let position = clamp(v, 0.0, 1.0) * 65535.0;
  let index = min(65534u, u32(position));
  let low = data[256u + index];
  return low + (data[257u + index] - low) * (position - f32(index));
}
fn evenByte(value: f32) -> u32 {
  let v = clamp(value, 0.0, 255.0);
  let lower = floor(v);
  let fraction = v - lower;
  let integer = u32(lower);
  return integer + select(0u, 1u, fraction > 0.5 || (fraction == 0.5 && (integer & 1u) != 0u));
}
fn packed(v: vec3<f32>, alpha: u32) -> u32 {
  return evenByte(v.r) | (evenByte(v.g) << 8u) | (evenByte(v.b) << 16u) | (alpha << 24u);
}
fn inside(id: vec3<u32>) -> bool { return id.x < p.image.x && id.y < p.image.y; }

// Exact Pillow BOX footprint indices are supplied by the CPU. F32 stage
// arithmetic is deliberately explicit; precision is qualified against a1a391.
@compute @workgroup_size(8, 8)
fn integrate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let x0 = offsets[id.x * 2u]; let x1 = offsets[id.x * 2u + 1u];
  let ybase = p.size.z * 2u + id.y * 2u;
  let y0 = offsets[ybase]; let y1 = offsets[ybase + 1u];
  var cells = vec3<f32>(0.0); var source = vec3<f32>(0.0); var drive = vec3<f32>(0.0);
  let wx = 1.0 / f32(max(1u, x1 - x0)); let wy = 1.0 / f32(max(1u, y1 - y0));
  for (var y = y0; y < y1; y++) {
    var cellRow = vec3<f32>(0.0); var sourceRow = vec3<f32>(0.0); var driveRow = vec3<f32>(0.0);
    for (var x = x0; x < x1; x++) {
      let index = y * p.size.x + x;
      let pixel = decoded(encodedInput[index]); let raw = decoded(original[index]);
      let gain = 1.0 + (3.30 * p.control.y) * ramp(0.012, 0.25, light(pixel));
      cellRow += pixel; sourceRow += raw; driveRow += pixel * gain;
    }
    cells += cellRow * wx; source += sourceRow * wx; drive += driveRow * wx;
  }
  cells *= wy; source *= wy; drive *= wy;
  let field = (0.34 * ramp(0.018, 0.30, light(cells))) * ramp(0.003, 0.065, light(source));
  result[id.y * p.image.x + id.x] = vec4<f32>(drive, field);
}

@compute @workgroup_size(8, 8)
fn apertureY(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sums = vec3<f32>(0.0);
  let area = (p.extra.x * p.extra.y) * 4.0;
  for (var channel = 0u; channel < 3u; channel++) {
    let selected = channel * 2u + p.action.x;
    let base = selected * (p.image.y + 1u) + id.y;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry]; let cell = a[response.x * p.size.z + id.x];
      let support = select(1.0 - cell.w, cell.w, p.action.x == 1u);
      let energy = (cell[channel] * area) * support;
      sums[channel] += energy * bitcast<f32>(response.y);
    }
  }
  result[id.y * p.image.x + id.x] = vec4<f32>(sums, 0.0);
}

@compute @workgroup_size(8, 8)
fn apertureCropX(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sums = vec3<f32>(0.0);
  for (var channel = 0u; channel < 3u; channel++) {
    let selected = channel * 2u + p.action.x;
    let base = selected * (p.image.z + 1u) + id.x + 20u;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry];
      sums[channel] += a[(id.y + 20u) * p.size.z + response.x][channel] * bitcast<f32>(response.y);
    }
  }
  let index = id.y * p.image.x + id.x;
  if (p.action.x == 0u) { result[index] = vec4<f32>(sums, 0.0); }
  else { result[index] = vec4<f32>(result[index].rgb + sums, 0.0); }
}

@compute @workgroup_size(8, 8)
fn fir(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sum = vec3<f32>(0.0); let radius = i32(p.action.z);
  for (var offset = -radius; offset <= radius; offset++) {
    let delta = select(vec2<i32>(offset, 0), vec2<i32>(0, offset), p.action.y == 1u);
    let q = clamp(vec2<i32>(id.xy) + delta, vec2<i32>(0), vec2<i32>(p.image.xy) - vec2<i32>(1));
    sum += a[u32(q.y) * p.image.x + u32(q.x)].rgb * data[u32(offset + radius)];
  }
  result[id.y * p.image.x + id.x] = vec4<f32>(sum, 0.0);
}

@compute @workgroup_size(8, 8)
fn firAccumulate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sum = vec3<f32>(0.0); let radius = i32(p.action.z);
  for (var offset = -radius; offset <= radius; offset++) {
    let delta = select(vec2<i32>(offset, 0), vec2<i32>(0, offset), p.action.y == 1u);
    let q = clamp(vec2<i32>(id.xy) + delta, vec2<i32>(0), vec2<i32>(p.image.xy) - vec2<i32>(1));
    sum += a[u32(q.y) * p.image.x + u32(q.x)].rgb * data[u32(offset + radius)];
  }
  result[id.y * p.image.x + id.x] = vec4<f32>(result[id.y * p.image.x + id.x].rgb + sum * p.coefficient.x, 0.0);
}

@compute @workgroup_size(8, 8)
fn box(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sum = vec3<f32>(0.0); let radius = i32(p.action.z);
  for (var offset = -radius; offset <= radius; offset++) {
    let delta = select(vec2<i32>(offset, 0), vec2<i32>(0, offset), p.action.y == 1u);
    let q = clamp(vec2<i32>(id.xy) + delta, vec2<i32>(0), vec2<i32>(p.image.xy) - vec2<i32>(1));
    sum += a[u32(q.y) * p.image.x + u32(q.x)].rgb;
  }
  result[id.y * p.image.x + id.x] = vec4<f32>(sum / f32(radius * 2 + 1), 0.0);
}

@compute @workgroup_size(8, 8)
fn scale(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  result[index] = vec4<f32>(a[index].rgb * p.coefficient.x, 0.0);
}

@compute @workgroup_size(8, 8)
fn accumulate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  result[index] = vec4<f32>(result[index].rgb + a[index].rgb * p.coefficient.x, 0.0);
}

@compute @workgroup_size(8, 8)
fn downsample(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let top = (id.y * 2u) * p.image.z + id.x * 2u;
  let value = ((a[top].rgb + a[top + 1u].rgb) +
               (a[top + p.image.z].rgb + a[top + p.image.z + 1u].rgb)) * 0.25;
  result[id.y * p.image.x + id.x] = vec4<f32>(value, 0.0);
}

@compute @workgroup_size(8, 8)
fn toneAmount(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x; let top = (id.y * 2u) * p.image.z + id.x * 2u;
  var rgb = ((a[top].rgb + a[top + 1u].rgb) +
             (a[top + p.image.z].rgb + a[top + p.image.z + 1u].rgb)) * 0.25;
  if (p.action.x == 1u) { rgb += b[index].rgb; }
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let mapped = 0.985 * (1.0 - exp(-peak / 1.45)); rgb *= mapped / max(peak, 1e-12);
  let clean = bytes(encodedInput[index]);
  let optical = vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b));
  encodedResult[index] = packed(clean.rgb + p.control.x * (optical - clean.rgb), u32(clean.w));
}

@compute @workgroup_size(8, 8)
fn softPrepare(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x; let rgb = decoded(encodedInput[index]);
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let support = 0.75 + 0.25 * ramp(0.01, 0.15, light(decoded(original[index])));
  let field = ((1.0 - ramp(0.16, 0.72, peak)) * max(0.0, 1.0 - peak)) * support;
  result[index] = vec4<f32>(rgb, field);
}

@compute @workgroup_size(8, 8)
fn softFinish(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  let bridge = (b[index].rgb * 0.20 + c[index].rgb * 0.12) * a[index].w;
  let rgb = a[index].rgb + bridge * p.control.z;
  encodedResult[index] = packed(vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b)), encodedInput[index] >> 24u);
}

@compute @workgroup_size(8, 8)
fn noise(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x; let count = p.image.x * p.image.y;
  let clean = bytes(encodedInput[index]); let peak = max(clean.r, max(clean.g, clean.b));
  let brightness = light(clean.rgb); let hot = 1.0 - ramp(205.0, 245.0, peak);
  let support = (0.40 + 0.60 * (1.0 - ramp(45.0, 200.0, brightness))) * hot;
  let dark = (1.0 - ramp(12.0, 65.0, brightness)) * hot;
  let chroma = vec3<f32>(data[count * 2u + index * 3u], data[count * 2u + index * 3u + 1u], data[count * 2u + index * 3u + 2u]);
  let mean = ((chroma.r + chroma.g) + chroma.b) / 3.0;
  let amplitude = 1.0 + p.extra.w * (data[index] - 1.0);
  let grain = amplitude * (vec3<f32>(data[count + index] * 9.20) + (chroma - vec3<f32>(mean)) * 3.70);
  var noisy = clean.rgb + grain * support + vec3<f32>(22.0, 23.0, 26.0) * dark;
  if (peak == 0.0) { noisy = clamp(noisy, vec3<f32>(1.0), vec3<f32>(40.0)); }
  encodedResult[index] = packed(clean.rgb + p.control.w * (noisy - clean.rgb), u32(clean.w));
}

@group(0) @binding(11) var destination: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8, 8)
fn outputTexture(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  textureStore(destination, vec2<i32>(id.xy), bytes(encodedInput[id.y * p.image.x + id.x]) / 255.0);
}
