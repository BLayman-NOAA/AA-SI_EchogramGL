/**
 * Lines drawn after the value layers, one draw per line.
 *
 * Each line's points are a storage buffer in data space, so a pan writes the
 * shared view buffer and nothing else. A line is a few hundred segments at
 * most, a handful of draws in all, so nothing is recorded into a bundle.
 */

import type { GpuContext } from '../device/context';
import { blendFor } from './blend';
import source from './passes/line.wgsl?raw';

/** Bytes in LineView: a mat3x3f padded to 48, then a vec2f, padded to 16. */
const VIEW_BYTES = 64;

/** Bytes in LineParams: a vec4f, then one f32, padded to 16. */
const PARAMS_BYTES = 32;

/** One line ready to upload: points as `packLine` makes them. */
export interface PackedLine {
  id: string;
  points: Float32Array<ArrayBuffer>;
  color: [number, number, number];
  width: number;
  opacity: number;
}

interface LineEntry {
  id: string;
  count: number;
  points: GPUBuffer;
  params: GPUBuffer;
  group: GPUBindGroup;
}

export interface LineStackOptions {
  context: GpuContext;
  format: GPUTextureFormat;
}

export class LineStack {
  private readonly viewBuffer: GPUBuffer;
  private entries = new Map<string, LineEntry>();
  private drawn = new Set<string>();
  private pipeline?: GPURenderPipeline;
  private generation = 0;

  private constructor(
    private readonly context: GpuContext,
    private readonly format: GPUTextureFormat,
  ) {
    this.viewBuffer = context.device.createBuffer({
      label: 'line view',
      size: VIEW_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static create(options: LineStackOptions): LineStack {
    return new LineStack(options.context, options.format);
  }

  private get device(): GPUDevice {
    return this.context.device;
  }

  /** The pass matrix as `clipMatrix` gives it, and the canvas in device pixels. */
  setView(matrix: Float32Array<ArrayBuffer>, viewport: [number, number]) {
    const block = new Float32Array(VIEW_BYTES / 4);
    block.set(matrix, 0);
    block[12] = viewport[0];
    block[13] = viewport[1];
    this.device.queue.writeBuffer(this.viewBuffer, 0, block);
  }

  /**
   * Replace the lines. A line keeping its id and its length is rewritten in
   * place; a line of fewer than two points has nothing to draw and is left out.
   */
  async setLines(lines: PackedLine[]) {
    const generation = ++this.generation;
    const pipeline = await this.context.pipelines.render({
      key: `line ${this.format}`,
      label: 'line pass',
      code: source,
      vertex: 'vs_line',
      fragment: 'fs_line',
      targets: [{ format: this.format, blend: blendFor('over') }],
    });
    // A later call, or destroy, came while the pipeline was found.
    if (generation !== this.generation) return;
    this.pipeline = pipeline;

    const previous = this.entries;
    this.entries = new Map();
    for (const line of lines) {
      const count = line.points.length / 2;
      if (count < 2) continue;
      let entry = previous.get(line.id);
      previous.delete(line.id);
      if (!entry || entry.count !== count) {
        if (entry) release(entry);
        entry = this.createEntry(line, count);
      }
      this.device.queue.writeBuffer(entry.points, 0, line.points);
      const params = new Float32Array(PARAMS_BYTES / 4);
      params.set([...line.color, line.opacity, line.width]);
      this.device.queue.writeBuffer(entry.params, 0, params);
      this.entries.set(line.id, entry);
    }
    for (const stale of previous.values()) release(stale);
  }

  /** Which lines draw this frame, without rebuilding anything. */
  setDrawn(ids: string[]) {
    this.drawn = new Set(ids);
  }

  draw(pass: GPURenderPassEncoder) {
    if (!this.pipeline) return;
    let bound = false;
    for (const entry of this.entries.values()) {
      if (!this.drawn.has(entry.id)) continue;
      if (!bound) pass.setPipeline(this.pipeline);
      bound = true;
      pass.setBindGroup(0, entry.group);
      pass.draw(4, entry.count - 1);
    }
  }

  destroy() {
    this.generation += 1;
    this.pipeline = undefined;
    for (const entry of this.entries.values()) release(entry);
    this.entries.clear();
    this.viewBuffer.destroy();
  }

  private createEntry(line: PackedLine, count: number): LineEntry {
    const points = this.device.createBuffer({
      label: `line points ${line.id}`,
      size: line.points.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const params = this.device.createBuffer({
      label: `line params ${line.id}`,
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const group = this.device.createBindGroup({
      label: `line ${line.id}`,
      layout: this.pipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuffer } },
        { binding: 1, resource: { buffer: params } },
        { binding: 2, resource: { buffer: points } },
      ],
    });
    return { id: line.id, count, points, params, group };
  }
}

function release(entry: LineEntry) {
  entry.points.destroy();
  entry.params.destroy();
}
