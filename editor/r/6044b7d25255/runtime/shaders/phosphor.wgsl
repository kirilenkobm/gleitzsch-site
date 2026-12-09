// Storage may use half precision; every kernel computes in float32.
alias Field = vec4<f32>;

struct Params {
  size: vec4<u32>,
  image: vec4<u32>,
  action: vec4<u32>,
  control: vec4<f32>,
  extra: vec4<f32>,
  coefficient: vec4<f32>,
  spreadGains: vec4<f32>,
  optical: vec4<u32>,
};
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> original: array<u32>;
@group(0) @binding(2) var<storage, read> encodedInput: array<u32>;
@group(0) @binding(3) var<storage, read> a: array<Field>;
@group(0) @binding(4) var<storage, read> b: array<Field>;
@group(0) @binding(5) var<storage, read_write> result: array<Field>;
@group(0) @binding(6) var<storage, read> data: array<f32>;
@group(0) @binding(7) var<storage, read> offsets: array<u32>;
@group(0) @binding(8) var<storage, read> responses: array<vec2<u32>>;
@group(0) @binding(9) var<storage, read_write> encodedResult: array<u32>;
@group(0) @binding(10) var<storage, read> c: array<Field>;

fn fieldA(index: u32) -> vec4<f32> { return vec4<f32>(a[index]); }
fn fieldB(index: u32) -> vec4<f32> { return vec4<f32>(b[index]); }
fn fieldC(index: u32) -> vec4<f32> { return vec4<f32>(c[index]); }
fn fieldResult(index: u32) -> vec4<f32> { return vec4<f32>(result[index]); }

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

struct MaterialNode {
  position: vec4<f32>,
  shape: vec4<f32>,
  energy: vec4<f32>,
  bounds: vec4<f32>,
};
@group(0) @binding(12) var<storage, read> materialNodes: array<MaterialNode>;
@group(0) @binding(13) var<storage, read> materialOffsets: array<u32>;
@group(0) @binding(14) var<storage, read> materialIndices: array<u32>;

// The CPU retains the original contour topology, chain phase and node order.
// Each pixel gathers only intersecting tiles, preserving additive order before
// the original quantization and linear-light Structure blend.
@compute @workgroup_size(8, 8)
fn materialRaster(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let tileSize = u32(p.coefficient.z);
  let tile = (id.y / tileSize) * p.action.w + id.x / tileSize;
  let position = vec2<f32>(id.xy);
  var rgb = vec3<f32>(0.0);
  for (var entry = materialOffsets[tile]; entry < materialOffsets[tile + 1u]; entry++) {
    let node = materialNodes[materialIndices[entry]];
    if (position.x < node.bounds.x || position.x > node.bounds.y ||
        position.y < node.bounds.z || position.y > node.bounds.w) { continue; }
    let delta = position - node.position.xy;
    let along = delta.x * node.position.z + delta.y * node.position.w;
    let across = -delta.x * node.position.w + delta.y * node.position.z;
    let u = along * node.shape.w;
    let v = across * node.energy.w;
    let exponent = u * u + v * v;
    if (exponent >= 12.0) { continue; }
    let weight = exp(-0.5 * exponent) * node.shape.z;
    rgb += node.energy.rgb * weight;
  }
  rgb /= 1.0 + max(rgb.r, max(rgb.g, rgb.b));
  let quantized = packed(vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b)), 255u);
  encodedResult[id.y * p.image.x + id.x] = quantized;
}

@compute @workgroup_size(8, 8)
fn materialBlend(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  let quantized = encodedInput[index];
  let clean = original[index];
  var resultRGB = bytes(quantized).rgb;
  if (p.coefficient.y < 1.0) {
    let raw = decoded(clean);
    let blended = raw + p.coefficient.y * (decoded(quantized) - raw);
    resultRGB = vec3<f32>(encoded(blended.r), encoded(blended.g), encoded(blended.b));
  }
  encodedResult[index] = packed(resultRGB, clean >> 24u);
}

// Exact Pillow BOX footprint indices are supplied by the CPU. F32 stage
// arithmetic is deliberately explicit; precision is qualified against a1a391.
fn integratedCell(id: vec3<u32>) -> vec4<f32> {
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
  return vec4<f32>(drive, field);
}
@compute @workgroup_size(8, 8)
fn integrate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  result[id.y * p.image.x + id.x] = Field(integratedCell(id));
}

@group(0) @binding(15) var<storage, read> projectedInput: array<vec4<f32>>;
@group(0) @binding(16) var<storage, read_write> projectedResult: array<vec4<f32>>;

// Core responses stay native; the two broad responses use area-averaged
// one-dimensional tables. Both consume the original full-resolution cells.
@compute @workgroup_size(8, 8)
fn regionY(@builtin(global_invocation_id) id: vec3<u32>) {
  let layers = p.optical.z * 2u;
  if (!inside(id) || id.z >= layers) { return; }
  var sums = vec3<f32>(0.0);
  let area = (p.extra.x * p.extra.y) * 4.0;
  let lobe = id.z / p.optical.z;
  for (var channel = 0u; channel < 3u; channel++) {
    let base = (channel * layers + id.z) * (p.image.y + 1u) + id.y;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry];
      let cell = projectedInput[response.x * p.size.z + id.x];
      let support = select(1.0 - cell.w, cell.w, lobe == 1u);
      let energy = (cell[channel] * area) * support;
      sums[channel] += energy * bitcast<f32>(response.y);
    }
  }
  projectedResult[(id.z * p.image.y + id.y) * p.size.z + id.x] = vec4<f32>(sums, 0.0);
}

@compute @workgroup_size(8, 8)
fn broadField(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let layers = p.optical.z * 2u;
  var rgb = vec3<f32>(0.0);
  for (var spread = 0u; spread < p.optical.z; spread++) {
    for (var lobe = 0u; lobe < 2u; lobe++) {
      let layer = lobe * p.optical.z + spread;
      var sums = vec3<f32>(0.0);
      for (var channel = 0u; channel < 3u; channel++) {
        let base = (channel * layers + layer) * (p.image.x + 1u) + id.x;
        for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
          let response = responses[entry];
          sums[channel] += projectedInput[(layer * p.image.y + id.y) * p.size.z + response.x][channel] * bitcast<f32>(response.y);
        }
      }
      rgb += sums * p.spreadGains[spread + p.optical.w];
    }
  }
  let tail = 4u * p.size.z * p.size.y;
  projectedResult[tail + id.y * p.image.x + id.x] = vec4<f32>(rgb, 0.0);
}

fn reducedPosition(pixel: vec2<u32>) -> vec2<f32> {
  return clamp((vec2<f32>(pixel) + vec2<f32>(0.5)) * vec2<f32>(p.optical.xy) /
    vec2<f32>(p.size.xy) - vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(p.optical.xy - vec2<u32>(1u)));
}

fn reconstructedBroad(pixel: vec2<u32>) -> vec3<f32> {
  let q = reducedPosition(pixel);
  let low = vec2<u32>(q); let high = min(low + vec2<u32>(1u), p.optical.xy - vec2<u32>(1u));
  let f = q - vec2<f32>(low); let tail = 4u * p.size.z * p.size.y;
  return projectedInput[tail + low.y * p.optical.x + low.x].rgb * ((1.0 - f.x) * (1.0 - f.y)) +
    projectedInput[tail + low.y * p.optical.x + high.x].rgb * (f.x * (1.0 - f.y)) +
    projectedInput[tail + high.y * p.optical.x + low.x].rgb * ((1.0 - f.x) * f.y) +
    projectedInput[tail + high.y * p.optical.x + high.x].rgb * (f.x * f.y);
}

@compute @workgroup_size(8, 8)
fn coreTone(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let layers = p.optical.z * 2u;
  var rgb = vec3<f32>(0.0);
  for (var spread = 0u; spread < p.optical.z; spread++) {
    for (var lobe = 0u; lobe < 2u; lobe++) {
      let layer = lobe * p.optical.z + spread;
      var sums = vec3<f32>(0.0);
      for (var channel = 0u; channel < 3u; channel++) {
        let base = (channel * layers + layer) * (p.image.x + 1u) + id.x;
        for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
          let response = responses[entry];
          sums[channel] += projectedInput[(layer * p.size.y + id.y) * p.size.z + response.x][channel] * bitcast<f32>(response.y);
        }
      }
      rgb += sums * p.spreadGains[spread + p.optical.w];
    }
  }
  rgb += reconstructedBroad(id.xy);
  let index = id.y * p.image.x + id.x;
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let mapped = 0.985 * (1.0 - exp(-peak / 1.45)); rgb *= mapped / max(peak, 1e-12);
  let clean = bytes(encodedInput[index]);
  let optical = vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b));
  encodedResult[index] = packed(clean.rgb + p.control.x * (optical - clean.rgb), u32(clean.w));
}

@compute @workgroup_size(8, 8)
fn integrateProjected(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  projectedResult[id.y * p.image.x + id.x] = integratedCell(id);
}

@compute @workgroup_size(8, 8)
fn projectedY(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sums = vec3<f32>(0.0);
  let area = (p.extra.x * p.extra.y) * 4.0;
  for (var channel = 0u; channel < 3u; channel++) {
    let selected = channel * 8u + p.action.y * 4u + p.action.x;
    let base = selected * (p.size.y + 1u) + id.y;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry]; let cell = projectedInput[response.x * p.size.z + id.x];
      let support = select(1.0 - cell.w, cell.w, p.action.y == 1u);
      let energy = (cell[channel] * area) * support;
      sums[channel] += energy * bitcast<f32>(response.y);
    }
  }
  projectedResult[id.y * p.image.x + id.x] = vec4<f32>(sums, 0.0);
}

@compute @workgroup_size(8, 8)
fn projectedX(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sums = vec3<f32>(0.0);
  for (var channel = 0u; channel < 3u; channel++) {
    let selected = channel * 8u + p.action.y * 4u + p.action.x;
    let base = selected * (p.size.x + 1u) + id.x;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry];
      sums[channel] += projectedInput[id.y * p.size.z + response.x][channel] * bitcast<f32>(response.y);
    }
  }
  let index = id.y * p.image.x + id.x;
  projectedResult[index] = vec4<f32>(projectedResult[index].rgb + sums * p.coefficient.x, 0.0);
}

@compute @workgroup_size(8, 8)
fn toneProjected(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  var rgb = projectedInput[index].rgb;
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let mapped = 0.985 * (1.0 - exp(-peak / 1.45)); rgb *= mapped / max(peak, 1e-12);
  let clean = bytes(encodedInput[index]);
  let optical = vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b));
  encodedResult[index] = packed(clean.rgb + p.control.x * (optical - clean.rgb), u32(clean.w));
}

@compute @workgroup_size(8, 8)
fn projectedYAll(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id) || id.z >= 8u) { return; }
  var sums = vec3<f32>(0.0);
  let area = (p.extra.x * p.extra.y) * 4.0;
  let lobe = id.z / 4u;
  for (var channel = 0u; channel < 3u; channel++) {
    let base = (channel * 8u + id.z) * (p.size.y + 1u) + id.y;
    for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
      let response = responses[entry]; let cell = projectedInput[response.x * p.size.z + id.x];
      let support = select(1.0 - cell.w, cell.w, lobe == 1u);
      let energy = (cell[channel] * area) * support;
      sums[channel] += energy * bitcast<f32>(response.y);
    }
  }
  projectedResult[(id.z * p.size.y + id.y) * p.size.z + id.x] = vec4<f32>(sums, 0.0);
}

@compute @workgroup_size(8, 8)
fn toneProjectedAll(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var rgb = vec3<f32>(0.0);
  for (var spread = 0u; spread < 4u; spread++) {
    for (var lobe = 0u; lobe < 2u; lobe++) {
      let layer = lobe * 4u + spread;
      var sums = vec3<f32>(0.0);
      for (var channel = 0u; channel < 3u; channel++) {
        let base = (channel * 8u + layer) * (p.size.x + 1u) + id.x;
        for (var entry = offsets[base]; entry < offsets[base + 1u]; entry++) {
          let response = responses[entry];
          sums[channel] += projectedInput[(layer * p.size.y + id.y) * p.size.z + response.x][channel] * bitcast<f32>(response.y);
        }
      }
      rgb += sums * p.spreadGains[spread];
    }
  }
  let index = id.y * p.image.x + id.x;
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let mapped = 0.985 * (1.0 - exp(-peak / 1.45)); rgb *= mapped / max(peak, 1e-12);
  let clean = bytes(encodedInput[index]);
  let optical = vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b));
  encodedResult[index] = packed(clean.rgb + p.control.x * (optical - clean.rgb), u32(clean.w));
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
      let response = responses[entry]; let cell = fieldA(response.x * p.size.z + id.x);
      let support = select(1.0 - cell.w, cell.w, p.action.x == 1u);
      let energy = (cell[channel] * area) * support;
      sums[channel] += energy * bitcast<f32>(response.y);
    }
  }
  result[id.y * p.image.x + id.x] = Field(vec4<f32>(sums, 0.0));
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
      sums[channel] += fieldA((id.y + 20u) * p.size.z + response.x)[channel] * bitcast<f32>(response.y);
    }
  }
  let index = id.y * p.image.x + id.x;
  if (p.action.x == 0u) { result[index] = Field(vec4<f32>(sums, 0.0)); }
  else { result[index] = Field(vec4<f32>(fieldResult(index).rgb + sums, 0.0)); }
}

@compute @workgroup_size(8, 8)
fn fir(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sum = vec3<f32>(0.0); let radius = i32(p.action.z);
  for (var offset = -radius; offset <= radius; offset++) {
    let delta = select(vec2<i32>(offset, 0), vec2<i32>(0, offset), p.action.y == 1u);
    let q = clamp(vec2<i32>(id.xy) + delta, vec2<i32>(0), vec2<i32>(p.image.xy) - vec2<i32>(1));
    sum += fieldA(u32(q.y) * p.image.x + u32(q.x)).rgb * data[u32(offset + radius)];
  }
  result[id.y * p.image.x + id.x] = Field(vec4<f32>(sum, 0.0));
}

@compute @workgroup_size(8, 8)
fn firAccumulate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var sum = vec3<f32>(0.0); let radius = i32(p.action.z);
  for (var offset = -radius; offset <= radius; offset++) {
    let delta = select(vec2<i32>(offset, 0), vec2<i32>(0, offset), p.action.y == 1u);
    let q = clamp(vec2<i32>(id.xy) + delta, vec2<i32>(0), vec2<i32>(p.image.xy) - vec2<i32>(1));
    sum += fieldA(u32(q.y) * p.image.x + u32(q.x)).rgb * data[u32(offset + radius)];
  }
  result[id.y * p.image.x + id.x] = Field(vec4<f32>(fieldResult(id.y * p.image.x + id.x).rgb + sum * p.coefficient.x, 0.0));
}

@compute @workgroup_size(64, 1, 1)
fn box(@builtin(global_invocation_id) id: vec3<u32>) {
  let vertical = p.action.y == 1u;
  let length = select(p.image.x, p.image.y, vertical);
  let lines = select(p.image.y, p.image.x, vertical);
  let chunk = p.action.x;
  let chunks = (length + chunk - 1u) / chunk;
  if (id.x >= lines * chunks) { return; }
  let line = id.x / chunks;
  let first = (id.x % chunks) * chunk;
  let last = min(first + chunk, length);
  let radius = i32(p.action.z);
  var sum = vec3<f32>(0.0);
  for (var offset = -radius; offset <= radius; offset++) {
    let position = u32(clamp(i32(first) + offset, 0, i32(length) - 1));
    let index = select(line * p.image.x + position, position * p.image.x + line, vertical);
    sum += fieldA(index).rgb;
  }
  for (var position = first; position < last; position++) {
    if (position > first) {
      let before = u32(clamp(i32(position) - radius - 1, 0, i32(length) - 1));
      let after = u32(clamp(i32(position) + radius, 0, i32(length) - 1));
      let beforeIndex = select(line * p.image.x + before, before * p.image.x + line, vertical);
      let afterIndex = select(line * p.image.x + after, after * p.image.x + line, vertical);
      sum -= fieldA(beforeIndex).rgb;
      sum += fieldA(afterIndex).rgb;
    }
    let index = select(line * p.image.x + position, position * p.image.x + line, vertical);
    result[index] = Field(vec4<f32>(sum / f32(radius * 2 + 1), 0.0));
  }
}

@compute @workgroup_size(8, 8)
fn scale(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  result[index] = Field(vec4<f32>(fieldA(index).rgb * p.coefficient.x, 0.0));
}

@compute @workgroup_size(8, 8)
fn accumulate(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  result[index] = Field(vec4<f32>(fieldResult(index).rgb + fieldA(index).rgb * p.coefficient.x, 0.0));
}

@compute @workgroup_size(8, 8)
fn downsample(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let top = (id.y * 2u) * p.image.z + id.x * 2u;
  let value = ((fieldA(top).rgb + fieldA(top + 1u).rgb) +
               (fieldA(top + p.image.z).rgb + fieldA(top + p.image.z + 1u).rgb)) * 0.25;
  result[id.y * p.image.x + id.x] = Field(vec4<f32>(value, 0.0));
}

@compute @workgroup_size(8, 8)
fn toneAmount(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x; let top = (id.y * 2u) * p.image.z + id.x * 2u;
  var rgb = ((fieldA(top).rgb + fieldA(top + 1u).rgb) +
             (fieldA(top + p.image.z).rgb + fieldA(top + p.image.z + 1u).rgb)) * 0.25;
  if (p.action.x == 1u) { rgb += fieldB(index).rgb; }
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
  result[index] = Field(vec4<f32>(rgb, field));
}

@compute @workgroup_size(8, 8)
fn softPrepareReduced(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  var rgb = vec3<f32>(0.0);
  if (p.size.x == p.image.x * 2u && p.size.y == p.image.y * 2u) {
    let top = id.y * 2u * p.size.x + id.x * 2u;
    rgb = ((decoded(encodedInput[top]) + decoded(encodedInput[top + 1u])) +
      (decoded(encodedInput[top + p.size.x]) + decoded(encodedInput[top + p.size.x + 1u]))) * 0.25;
  } else {
    let low = vec2<f32>(id.xy) * vec2<f32>(p.size.xy) / vec2<f32>(p.image.xy);
    let high = vec2<f32>(id.xy + vec2<u32>(1u)) * vec2<f32>(p.size.xy) / vec2<f32>(p.image.xy);
    for (var y = u32(low.y); y < min(p.size.y, u32(ceil(high.y))); y++) {
      let wy = min(high.y, f32(y + 1u)) - max(low.y, f32(y));
      for (var x = u32(low.x); x < min(p.size.x, u32(ceil(high.x))); x++) {
        let wx = min(high.x, f32(x + 1u)) - max(low.x, f32(x));
        rgb += decoded(encodedInput[y * p.size.x + x]) * (wx * wy);
      }
    }
    rgb /= (high.x - low.x) * (high.y - low.y);
  }
  result[id.y * p.image.x + id.x] = Field(vec4<f32>(rgb, 0.0));
}

fn reconstructedBlur(pixel: vec2<u32>, broad: bool) -> vec3<f32> {
  let q = reducedPosition(pixel);
  let low = vec2<u32>(q); let high = min(low + vec2<u32>(1u), p.optical.xy - vec2<u32>(1u));
  let f = q - vec2<f32>(low);
  let i00 = low.y * p.optical.x + low.x; let i10 = low.y * p.optical.x + high.x;
  let i01 = high.y * p.optical.x + low.x; let i11 = high.y * p.optical.x + high.x;
  if (broad) {
    return fieldC(i00).rgb * ((1.0 - f.x) * (1.0 - f.y)) + fieldC(i10).rgb * (f.x * (1.0 - f.y)) +
      fieldC(i01).rgb * ((1.0 - f.x) * f.y) + fieldC(i11).rgb * (f.x * f.y);
  }
  return fieldB(i00).rgb * ((1.0 - f.x) * (1.0 - f.y)) + fieldB(i10).rgb * (f.x * (1.0 - f.y)) +
    fieldB(i01).rgb * ((1.0 - f.x) * f.y) + fieldB(i11).rgb * (f.x * f.y);
}

@compute @workgroup_size(8, 8)
fn softFinishReduced(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  let pixel = decoded(encodedInput[index]); let peak = max(pixel.r, max(pixel.g, pixel.b));
  let support = 0.75 + 0.25 * ramp(0.01, 0.15, light(decoded(original[index])));
  let field = ((1.0 - ramp(0.16, 0.72, peak)) * max(0.0, 1.0 - peak)) * support;
  let bridge = (reconstructedBlur(id.xy, false) * 0.20 + reconstructedBlur(id.xy, true) * 0.12) * field;
  let rgb = pixel + bridge * p.control.z;
  encodedResult[index] = packed(vec3<f32>(encoded(rgb.r), encoded(rgb.g), encoded(rgb.b)), encodedInput[index] >> 24u);
}

@compute @workgroup_size(8, 8)
fn softFinish(@builtin(global_invocation_id) id: vec3<u32>) {
  if (!inside(id)) { return; }
  let index = id.y * p.image.x + id.x;
  let bridge = (fieldB(index).rgb * 0.20 + fieldC(index).rgb * 0.12) * fieldA(index).w;
  let rgb = fieldA(index).rgb + bridge * p.control.z;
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
