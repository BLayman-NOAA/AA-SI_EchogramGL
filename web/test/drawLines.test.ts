import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GpuContext } from '../src/device/context';
import { type PackedLine, LineStack } from '../src/render/drawLines';

/** A device that counts what is made on it, and a pipeline found when the test says. */
function fakeContext() {
  let found!: (pipeline: GPURenderPipeline) => void;
  const pipeline = new Promise<GPURenderPipeline>((resolve) => {
    found = resolve;
  });
  const device = {
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
    createBindGroup: vi.fn(() => ({})),
    queue: { writeBuffer: vi.fn() },
  };
  const context = { device, pipelines: { render: () => pipeline } };
  const ready = () => found({ getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline);
  return { context: context as unknown as GpuContext, device, ready };
}

function line(id: string): PackedLine {
  return { id, points: Float32Array.from([0, 10, 1, 11]), color: [1, 0, 1], width: 2, opacity: 1 };
}

function fakePass() {
  return { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn() };
}

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, STORAGE: 128 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the line stack', () => {
  it('uploads a line once its pipeline is found', async () => {
    const { context, device, ready } = fakeContext();
    const stack = LineStack.create({ context, format: 'bgra8unorm' });
    const pending = stack.setLines([line('a')]);
    ready();
    await pending;
    // The view buffer, then the line's points and params.
    expect(device.createBuffer).toHaveBeenCalledTimes(3);
    expect(device.createBindGroup).toHaveBeenCalledTimes(1);
    const pass = fakePass();
    stack.setDrawn(['a']);
    stack.draw(pass as unknown as GPURenderPassEncoder);
    expect(pass.draw).toHaveBeenCalledWith(4, 1);
  });

  it('makes nothing on a stack destroyed while its pipeline was found', async () => {
    const { context, device, ready } = fakeContext();
    const stack = LineStack.create({ context, format: 'bgra8unorm' });
    const pending = stack.setLines([line('a')]);
    stack.destroy();
    ready();
    await pending;
    expect(device.createBuffer).toHaveBeenCalledTimes(1);
    expect(device.createBindGroup).not.toHaveBeenCalled();
    const pass = fakePass();
    stack.setDrawn(['a']);
    stack.draw(pass as unknown as GPURenderPassEncoder);
    expect(pass.setPipeline).not.toHaveBeenCalled();
  });
});
