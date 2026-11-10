import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EchogramView } from '../src/app/EchogramView';
import { type LayerSpec, layerSpec } from '../src/app/layers';
import { ArrayCache } from '../src/data/cache';
import type { ChannelValues, LevelReader } from '../src/data/contract';
import type { Header, PieceSetSpec } from '../src/data/pieces';
import type { GpuContext } from '../src/device/context';

const SECOND = 1e9;
const START = 1_469_000_000 * SECOND;
const PINGS = 40;
const SAMPLES = 20;

/** What each mount holds: its vertical reference and where its first sample sits. */
const mounts = new Map<string, { verticalRef: 'range' | 'depth'; top: number }>();

vi.mock('../src/data/pieces', async (original) => {
  const actual = await original<typeof import('../src/data/pieces')>();
  const { EchogramStore } = await import('../src/data/store');
  return {
    ...actual,
    fetchJson: async (url: string) => header(url.split('/').pop()!),
    describedStore: async (found: Header) =>
      new EchogramStore(
        actual.multiscalesOf(found),
        undefined as never,
        undefined,
        reader(mounts.get(found.var)!.top),
      ),
  };
});

function header(mount: string): Header {
  const { verticalRef } = mounts.get(mount)!;
  return {
    var: mount,
    kind: 'mvbs',
    dims: ['channel', 'ping_time', verticalRef === 'depth' ? 'depth' : 'echo_range'],
    order: { channel: 0, ping: 1, sample: 2 },
    shape: [1, PINGS, SAMPLES],
    chunks: [1, PINGS, SAMPLES],
    dtype: 'float32',
    channels: 1,
    pings: PINGS,
    samples: SAMPLES,
    dataType: 'Sv',
    verticalRef,
    rangeVar: verticalRef === 'depth' ? 'depth' : 'echo_range',
    gridded: true,
    binLabel: 'start',
    hasGps: false,
    nodata: -9999,
    nodataThreshold: -5000,
    sidecars: {},
  };
}

function reader(top: number): LevelReader {
  return {
    index: 0,
    entry: { path: '', factors: { ping: 1, sample: 1 } },
    valueName: 'Sv',
    channels: 1,
    pings: PINGS,
    samples: SAMPLES,
    async readWindow(_channel, rows, columns): Promise<ChannelValues> {
      const count = (rows[1] - rows[0]) * (columns[1] - columns[0]);
      return {
        data: new Uint16Array(count),
        pings: rows[1] - rows[0],
        samples: columns[1] - columns[0],
      };
    },
    async readChannel() {
      return this.readWindow(0, [0, PINGS], [0, SAMPLES]);
    },
    async readSidecar(name) {
      if (name !== 'ping_time') return undefined;
      return Float64Array.from({ length: PINGS }, (_, i) => START + i * 5 * SECOND);
    },
    async geometry() {
      return {
        rangeStart: new Float64Array(PINGS).fill(top),
        rangeStep: new Float64Array(PINGS).fill(1),
      };
    },
  };
}

/** A step of one dataset, as the recipe manager hands over an unmapped step. */
function step(name: string, mount: string, instance = 'instance'): PieceSetSpec {
  return {
    name,
    pieces: [
      {
        id: instance,
        label: name,
        start: START,
        end: START + (PINGS - 1) * 5 * SECOND,
        pings: PINGS,
        channels: 1,
        samples: SAMPLES,
        bytes: 1000,
        header: `http://127.0.0.1:8000/api/describe/${mount}`,
        store: `http://127.0.0.1:8000/mount/${mount}/`,
      },
    ],
  };
}

interface FakeBuffer {
  label: string;
  data?: Float32Array;
  destroyed: boolean;
  destroy(): void;
}

interface FakeGroup {
  label: string;
  entries: { binding: number; resource: unknown }[];
}

/** A device that keeps what is written to its buffers and what each bundle records. */
function fakeContext() {
  const executed: { calls: unknown[][] }[][] = [];
  const pipelines = new Map<string, unknown>();
  const texture = () => ({ destroy() {}, createView: () => ({}) });
  const device = {
    createBuffer: (descriptor: { label: string }): FakeBuffer => ({
      label: descriptor.label,
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }),
    createTexture: texture,
    createSampler: (descriptor: object) => ({ ...descriptor }),
    createBindGroup: (descriptor: FakeGroup) => ({ ...descriptor }),
    createRenderBundleEncoder: () => {
      const calls: unknown[][] = [];
      return {
        setPipeline: (pipeline: unknown) => calls.push(['pipeline', pipeline]),
        setBindGroup: (index: number, group: unknown) => calls.push(['group', index, group]),
        draw: (...args: number[]) => calls.push(['draw', ...args]),
        finish: () => ({ calls }),
      };
    },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        executeBundles: (bundles: { calls: unknown[][] }[]) => executed.push(bundles),
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: (buffer: FakeBuffer, _offset: number, data: ArrayBuffer | Float32Array) => {
        buffer.data = new Float32Array(data instanceof ArrayBuffer ? data : data.buffer).slice();
      },
      writeTexture() {},
      submit() {},
    },
  };
  const context = {
    device,
    format: 'bgra8unorm',
    pipelines: {
      render: async (descriptor: { key: string }) => {
        if (!pipelines.has(descriptor.key)) {
          pipelines.set(descriptor.key, {
            key: descriptor.key,
            getBindGroupLayout: () => ({}),
          });
        }
        return pipelines.get(descriptor.key);
      },
    },
    pool: { share: 1e9, inUse: 0, acquire: texture, release() {} },
    tiles: new ArrayCache<ChannelValues>({ budget: 1e9 }),
    limits: { maxTextureDimension2D: 8192 },
    onDeviceLost: () => () => undefined,
  };
  return { context: context as unknown as GpuContext, executed };
}

/** The limits each layer was last drawn with, by layer id, from the newest bundle. */
function drawnLimits(executed: { calls: unknown[][] }[][]): Map<string, number[]> {
  const found = new Map<string, number[]>();
  const calls = executed[executed.length - 1]?.[0]?.calls ?? [];
  let current: number[] | undefined;
  let layer: string | undefined;
  for (const call of calls) {
    if (call[0] === 'group' && call[1] === 0) {
      const group = call[2] as FakeGroup;
      layer = group.label.match(/^layer (\S+) level/)![1];
      const params = group.entries.find((entry) => entry.binding === 1)!.resource as {
        buffer: FakeBuffer;
      };
      expect(params.buffer.destroyed).toBe(false);
      current = [...params.buffer.data!.slice(0, 2)];
    }
    if (call[0] === 'draw' && layer && current) found.set(layer, current);
  }
  return found;
}

function fakeCanvas() {
  return {
    style: {},
    width: 0,
    height: 0,
    clientWidth: 800,
    clientHeight: 600,
    getContext: () => ({
      configure() {},
      unconfigure() {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    }),
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    remove() {},
  };
}

async function settle() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** What a view asks of the window it is shown in. A frame comes on the next turn. */
function fakeWindow() {
  return {
    devicePixelRatio: 1,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0) as unknown as number,
    cancelAnimationFrame: (handle: number) => clearTimeout(handle),
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms) as unknown as number,
    clearTimeout: (handle: number) => clearTimeout(handle),
  };
}

/** A container in a window, as the view reads it: where its canvas is made and whose frames it draws on. */
function fakeContainer(shownIn = fakeWindow()): HTMLElement {
  const ownerDocument = { defaultView: shownIn, createElement: fakeCanvas };
  return { ownerDocument, appendChild() {} } as unknown as HTMLElement;
}

beforeEach(() => {
  mounts.clear();
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, STORAGE: 128 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
});

/** Views a test opened, closed after it whether it passed or not. */
const opened: { destroy(): void }[] = [];

afterEach(() => {
  for (const held of opened.splice(0)) held.destroy();
  vi.unstubAllGlobals();
});

/** A view drawing noise under an MVBS step, the way the client's pane holds them. */
async function open(
  mvbs: { verticalRef: 'range' | 'depth'; top: number },
  container = fakeContainer(),
) {
  mounts.set('noise', { verticalRef: 'depth', top: 7 });
  mounts.set('mvbs-old', mvbs);
  const { context, executed } = fakeContext();
  const errors: unknown[] = [];
  const view = new EchogramView({
    container,
    context,
    onError: (error) => errors.push(error),
  });
  opened.push(view);
  const noise: LayerSpec = { id: 'noise', source: 'noise', channel: 0, clim: [-80, -20] };
  const steps: LayerSpec = { id: 'mvbs', source: 'mvbs', channel: 0, clim: [-80, -20] };
  await view.addSource('noise', step('remove_noise', 'noise'), { layers: [noise] });
  await view.addSource('mvbs', step('compute_mvbs', 'mvbs-old'), { layers: [noise, steps] });
  await settle();
  return { view, executed, errors };
}

/** The stack as the panel reads it back, with one layer's limits changed. */
function withLimits(view: EchogramView, id: string, clim: [number, number]): LayerSpec[] {
  return view.layers.map((layer) => ({
    ...layerSpec(layer),
    clim: layer.id === id ? clim : layer.clim,
  }));
}

describe('a step drawn again in place', () => {
  for (const [name, before, after] of [
    ['on the same reference', { verticalRef: 'depth', top: 7 }, { verticalRef: 'depth', top: 7 }],
    ['moved from range to depth', { verticalRef: 'range', top: 0 }, { verticalRef: 'depth', top: 7 }],
  ] as const) {
    it(`still answers its layer's controls, ${name}`, async () => {
      const { view, executed, errors } = await open(before);
      expect(drawnLimits(executed).get('mvbs')).toEqual([-80, -20]);

      mounts.set('mvbs-new', after);
      await view.replaceSource('mvbs', step('compute_mvbs', 'mvbs-new'));
      await settle();
      expect(drawnLimits(executed).has('mvbs')).toBe(true);

      await view.setOptions({ layers: withLimits(view, 'mvbs', [-70, -30]) });
      await settle();
      expect(errors).toEqual([]);
      expect(view.layers.find((layer) => layer.id === 'mvbs')!.clim).toEqual([-70, -30]);
      const drawn = drawnLimits(executed);
      expect(drawn.get('mvbs')).toEqual([-70, -30]);
      expect(drawn.get('noise')).toEqual([-80, -20]);
    });
  }
});

describe('a view in a window its host opened', () => {
  it('draws on the frames of that window, as the one the script is in gets none while covered', async () => {
    const frames: (() => void)[] = [];
    const shownIn = {
      ...fakeWindow(),
      requestAnimationFrame: (run: () => void) => frames.push(run),
    };
    // The script's window gives no frame: its callbacks are never run.
    const own = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', own);
    const { view, executed } = await open({ verticalRef: 'depth', top: 7 }, fakeContainer(shownIn));

    expect(own).not.toHaveBeenCalled();
    expect(view.info!.tiles.uploading).toBeGreaterThan(0);
    expect(drawnLimits(executed).size).toBe(0);

    while (frames.length) frames.shift()!();
    expect(view.info!.tiles.uploading).toBe(0);
    expect(drawnLimits(executed).get('mvbs')).toEqual([-80, -20]);
  });
});

/** The document the panel's elements are in, set for each test. */
let page: { defaultView: unknown; createElement: (tag: string) => unknown };

/** Enough of the DOM for the panel's controls, which only append, label and listen. */
class FakeElement {
  children: (FakeElement | string)[] = [];
  parent?: FakeElement;
  className = '';
  id = '';
  title = '';
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = { add: (name: string) => (this.className = `${this.className} ${name}`.trim()) };
  private listeners = new Map<string, (() => void)[]>();

  constructor(readonly tagName: string) {}

  get ownerDocument() {
    return page;
  }

  get options(): FakeElement[] {
    return this.children.filter(
      (child): child is FakeElement => typeof child !== 'string' && child.tagName === 'option',
    );
  }

  get textContent(): string {
    return this.children
      .map((child) => (typeof child === 'string' ? child : child.textContent))
      .join('');
  }

  set textContent(text: string) {
    this.children = text ? [text] : [];
  }

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node !== 'string') node.parent = this;
      this.children.push(node);
      // A select shows its first option until one is chosen.
      if (this.tagName === 'select' && !this.value && typeof node !== 'string') {
        this.value = node.value;
      }
    }
  }

  appendChild(node: FakeElement) {
    this.append(node);
  }

  prepend(...nodes: (FakeElement | string)[]) {
    this.children.unshift(...nodes);
  }

  insertBefore(node: FakeElement, before: FakeElement) {
    const at = this.children.indexOf(before);
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
  }

  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.children = [];
    if (this.tagName === 'select') this.value = '';
    this.append(...nodes);
  }

  remove() {}

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener() {}

  dispatch(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

function all(root: FakeElement): FakeElement[] {
  return root.children.flatMap((child) =>
    child instanceof FakeElement ? [child, ...all(child)] : [],
  );
}

/** The low limit box of the layer row reading a source. */
function lowLimit(root: FakeElement, source: string): FakeElement {
  const rows = all(root).filter(
    (element) =>
      element.className === 'layer' &&
      element.children.some(
        (child) => typeof child !== 'string' && child.tagName === 'select' && child.value === source,
      ),
  );
  expect(rows).toHaveLength(1);
  return (rows[0].children as FakeElement[]).find((child) => child.className === 'clim')!;
}

describe('a step drawn again in place, through the panel', () => {
  beforeEach(() => {
    const doc = {
      defaultView: fakeWindow(),
      head: new FakeElement('head'),
      activeElement: null,
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : new FakeElement(tag)),
      getElementById: () => null,
    };
    page = doc;
    vi.stubGlobal('window', { document: doc });
    vi.stubGlobal('Option', function Option(label: string, value: string) {
      const option = new FakeElement('option');
      option.textContent = label;
      option.value = value;
      return option;
    });
  });

  for (const [name, before, after] of [
    ['on the same reference', { verticalRef: 'depth', top: 7 }, { verticalRef: 'depth', top: 7 }],
    ['moved from range to depth', { verticalRef: 'range', top: 0 }, { verticalRef: 'depth', top: 7 }],
  ] as const) {
    it(`still answers its row, ${name}`, async () => {
      const { EchogramPanel } = await import('../src/panel/EchogramPanel');
      mounts.set('noise', { verticalRef: 'depth', top: 7 });
      mounts.set('mvbs-old', before);
      mounts.set('mvbs-new', after);
      const { context, executed } = fakeContext();
      const container = new FakeElement('div');
      const errors: unknown[] = [];
      const panel = new EchogramPanel({
        container: container as unknown as HTMLElement,
        context,
        onError: (error) => errors.push(error),
      });
      opened.push(panel);
      await panel.addSource('noise', step('remove_noise', 'noise'));
      await panel.addSource('mvbs', step('compute_mvbs', 'mvbs-old'));
      await settle();
      await panel.replaceSource('mvbs', step('compute_mvbs', 'mvbs-new'));
      await settle();

      const low = lowLimit(container, 'mvbs');
      low.value = '-60';
      low.dispatch('input');
      await settle();
      expect(errors).toEqual([]);
      expect(panel.view.layers.find((layer) => layer.source === 'mvbs')!.clim[0]).toBe(-60);
      expect(drawnLimits(executed).get('mvbs-layer')![0]).toBe(-60);
    });
  }
});
