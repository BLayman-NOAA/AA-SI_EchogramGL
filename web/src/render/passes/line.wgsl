// Line pass: a polyline over the value layers.
//
// One instance per segment, four vertices, a quad from one point to the next
// as wide as the line. Points are in data space, x in seconds from the view's
// epoch and y in metres, so a pan is a new matrix and nothing else. The width
// is in device pixels, so the quad is widened after the matrix, in pixels,
// which is what the viewport size is for.
//
// A NaN at either end of a segment is a gap in the line: every corner of that
// quad lands at the same point outside clip space and nothing rasterises.
// Segments meet with plain butt ends, which at two to four pixels reads as
// one line.

struct LineView {
    matrix: mat3x3f,
    // Canvas size in device pixels.
    viewport: vec2f,
};

struct LineParams {
    color: vec4f,
    width: f32,
};

@group(0) @binding(0) var<uniform> view: LineView;
@group(0) @binding(1) var<uniform> params: LineParams;
@group(0) @binding(2) var<storage, read> points: array<vec2f>;

// WGSL has no isNan, and a compiler may fold `x != x` away under fast math, so
// a gap is tested by its bits: every exponent bit set, the mantissa not zero.
fn isGap(value: f32) -> bool {
    let bits = bitcast<u32>(value);
    return (bits & 0x7f800000u) == 0x7f800000u && (bits & 0x007fffffu) != 0u;
}

fn toPixels(point: vec2f) -> vec2f {
    let clip = view.matrix * vec3f(point, 1.0);
    return (clip.xy * 0.5 + 0.5) * view.viewport;
}

@vertex
fn vs_line(
    @builtin(vertex_index) corner: u32,
    @builtin(instance_index) segment: u32,
) -> @builtin(position) vec4f {
    let a = points[segment];
    let b = points[segment + 1u];
    if (isGap(a.x) || isGap(a.y) || isGap(b.x) || isGap(b.y)) {
        return vec4f(2.0, 2.0, 0.0, 1.0);
    }
    let pa = toPixels(a);
    let pb = toPixels(b);
    let along = pb - pa;
    let span = max(sqrt(dot(along, along)), 1e-6);
    let normal = vec2f(-along.y, along.x) / span;

    // Triangle strip corners: bit 0 picks the end, bit 1 the side.
    let tip = select(pa, pb, (corner & 1u) == 1u);
    let side = select(-0.5, 0.5, (corner >> 1u) == 1u);
    let pixel = tip + normal * params.width * side;
    let clip = pixel / view.viewport * 2.0 - 1.0;
    return vec4f(clip, 0.0, 1.0);
}

@fragment
fn fs_line() -> @location(0) vec4f {
    return params.color;
}
