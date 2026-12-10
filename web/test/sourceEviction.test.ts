import { describe, expect, it } from 'vitest';

import { resolveLayers } from '../src/app/layers';
import { PyramidSource, type SourceHost } from '../src/app/Source';
import { ArrayCache } from '../src/data/cache';
import type { ChannelValues, LevelReader, Multiscales } from '../src/data/contract';
import { EchogramStore, PriorityStore } from '../src/data/store';
import { Uploader } from '../src/data/uploader';

const PINGS = 100;
const SAMPLES = 50;

/** What the fake store holds: nodata in sample 0, a value set by position elsewhere. */
function valueAt(ping: number, sample: number): number {
  return sample === 0 ? -9999 : -40 - sample - (ping % 4) * 0.25;
}

/** One level of zeros, read on the main thread. */
function reader(): LevelReader {
  return {
    index: 0,
    entry: { path: '', factors: { ping: 1, sample: 1 } },
    valueName: 'Sv',
    channels: 1,
    pings: PINGS,
    samples: SAMPLES,
    async readWindow(_channel, pings, samples): Promise<ChannelValues> {
      const rows = pings[1] - pings[0];
      const columns = samples[1] - samples[0];
      const half = new Float16Array(rows * columns);
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          half[row * columns + column] = valueAt(pings[0] + row, samples[0] + column);
        }
      }
      return { data: new Uint16Array(half.buffer), pings: rows, samples: columns };
    },
    async readChannel() {
      return this.readWindow(0, [0, PINGS], [0, SAMPLES]);
    },
    async readSidecar(name) {
      if (name !== 'ping_time') return undefined;
      return Float64Array.from({ length: PINGS }, (_, i) => i * 1e9);
    },
    async geometry() {
      return {
        rangeStart: new Float64Array(PINGS),
        rangeStep: new Float64Array(PINGS).fill(1),
      };
    },
  };
}

const multiscales: Multiscales = {
  name: 'Sv',
  axes: [],
  datasets: [{ path: '', factors: { ping: 1, sample: 1 } }],
  aggregation: 'none',
  nodata: -9999,
  nodataThreshold: -5000,
  dataType: 'Sv',
  channelDim: 'channel',
  verticalRef: 'depth',
};

/** A host with a pool that never runs out and a device that writes nowhere. */
function host(uploader: Uploader) {
  const pool = {
    share: 1e9,
    inUse: 0,
    acquire: (width: number, height: number) => ({ width, height }),
    release() {},
  };
  const state = {
    context: {
      pool,
      tiles: new ArrayCache({ budget: 1e9 }),
      device: { queue: { writeTexture() {} } },
      limits: { maxTextureDimension2D: 8192 },
    },
    decode: undefined,
    uploader,
    layer: undefined,
    viewport: { x: [-1, PINGS + 1], y: [-1, SAMPLES + 1], panel: { width: 800, height: 600 } },
    xUnit: 'seconds',
    yUnit: 'meters',
    levelChoice: 'auto',
    pixelsPerPing: 2,
    generation: 0,
    clock: 1,
    destroyed: false,
    motion: { velocity: 0, moving: false },
    sourceCount: 1,
    epoch: (first: number) => first,
    levelLoaded() {},
    onError(error: unknown) {
      throw error;
    },
  };
  return state as unknown as SourceHost & { clock: number };
}

async function resident(pins: boolean, held = host(new Uploader())) {
  const uploader = (held as unknown as { uploader: Uploader }).uploader;
  const store = new EchogramStore(multiscales, undefined as never, undefined, reader());
  const chunks = new PriorityStore({ get: async () => undefined });
  let plane = 0;
  const allocate = (count: number) => (plane += count) - count;
  const source = PyramidSource.fromStore(
    'piece',
    store,
    chunks,
    false,
    undefined,
    allocate,
    held,
    pins,
  );
  await source.ensureLevel(0);
  const layer = resolveLayers([{ channel: 0 }], {
    color: { colormap: 'viridis' },
    clim: [-80, -20],
    opacity: 1,
    filter: 'nearest',
  })[0];
  source.refresh([layer], [0]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  uploader.drain();
  // A later refresh, so nothing is marked as wanted on this one.
  held.clock = 2;
  return source;
}

describe('eviction of a single level source', () => {
  it('holds the coarsest level of a pyramid survey wide', async () => {
    const source = await resident(true);
    expect(source.status.resident).toBeGreaterThan(0);
    expect(source.spare(performance.now() + 60_000, 1)).toHaveLength(0);
  });

  it('offers every tile of a piece, whose one level is not pinned', async () => {
    const source = await resident(false);
    const count = source.status.resident;
    expect(count).toBeGreaterThan(0);
    const spare = source.spare(performance.now() + 60_000, 1);
    expect(spare).toHaveLength(count);
    for (const tile of spare) tile.release();
    expect(source.status.resident).toBe(0);
  });
});

describe('what is under a point', () => {
  it('reads the cell drawn there and its value from the cached tile', async () => {
    const source = await resident(false);
    // Pings sit one second apart from the first, samples one metre apart.
    const found = source.probe(10.2, 7.1, 0)!;
    expect(found.ping).toBe(10);
    expect(found.sample).toBe(7);
    expect(found.level).toBe(0);
    expect(found.factor).toBe(1);
    expect(found.x).toEqual([9.5, 10.5]);
    expect(found.y).toEqual([6.5, 7.5]);
    expect(found.value).toBe(valueAt(10, 7));
  });

  it('says no data rather than a sentinel', async () => {
    const source = await resident(false);
    expect(source.probe(3, 0.2, 0)!.value).toBeNull();
  });

  it('gives nothing below the deepest sample', async () => {
    const source = await resident(false);
    expect(source.probe(3, SAMPLES + 2, 0)).toBeUndefined();
  });

  it('has a cell but no value once the cache has let the values go', async () => {
    const held = host(new Uploader());
    const source = await resident(false, held);
    (held.context.tiles as ArrayCache<ChannelValues>).clear();
    const found = source.probe(10, 7, 0)!;
    expect(found.ping).toBe(10);
    expect(found.value).toBeUndefined();
    // Where to read it back from the texture being drawn instead.
    expect(found.texel).toMatchObject({ x: 7, y: 10 });
    expect(found.texel!.held()).toBe(true);
    for (const tile of source.spare(performance.now() + 60_000, 1)) tile.release();
    expect(found.texel!.held()).toBe(false);
  });

  it('gives nothing where no tile is resident', async () => {
    const source = await resident(false);
    for (const tile of source.spare(performance.now() + 60_000, 1)) tile.release();
    expect(source.probe(10, 7, 0)).toBeUndefined();
  });
});

/** One level of a pyramid in tiles of four pings, each ping time in seconds. */
function levelOf(index: number, times: number[], channels = 1): LevelReader {
  const samples = 4;
  return {
    index,
    entry: { path: String(index), factors: { ping: 2 ** index, sample: 1 } },
    valueName: 'Sv',
    channels,
    pings: times.length,
    samples,
    async readWindow(_channel, pings, columns): Promise<ChannelValues> {
      const rows = pings[1] - pings[0];
      const half = new Float16Array(rows * (columns[1] - columns[0])).fill(-50 - index);
      return { data: new Uint16Array(half.buffer), pings: rows, samples: columns[1] - columns[0] };
    },
    async readChannel() {
      return this.readWindow(0, [0, times.length], [0, samples]);
    },
    async readSidecar(name) {
      return name === 'ping_time' ? Float64Array.from(times, (t) => t * 1e9) : undefined;
    },
    async geometry() {
      return {
        rangeStart: new Float64Array(times.length),
        rangeStep: new Float64Array(times.length).fill(1),
      };
    },
  };
}

/** Each level the mean time of pairs of the one below it. */
function coarsened(times: number[]): number[] {
  return Array.from({ length: times.length / 2 }, (_, i) => (times[2 * i] + times[2 * i + 1]) / 2);
}

type TestHost = Record<string, unknown> & {
  clock: number;
  context: { limits: { maxTextureDimension2D: number } };
};

/** A pyramid over these ping times, opened at level 0. */
async function pyramid(levels: number[][], channels = 1, held = host(new Uploader())) {
  const test = held as unknown as TestHost;
  test.context.limits.maxTextureDimension2D = 4;
  test.levelChoice = 0;
  test.epoch = () => 0;
  test.viewport = { x: [-1, 16], y: [0, 4], panel: { width: 800, height: 600 } };
  const readers = levels.map((times, index) => levelOf(index, times, channels));
  const store = {
    multiscales: { ...multiscales, datasets: readers.map((reader) => reader.entry) },
    levelCount: readers.length,
    level: async (index: number) => readers[index],
  } as unknown as EchogramStore;
  let plane = 0;
  const source = PyramidSource.fromStore(
    'pyramid',
    store,
    new PriorityStore({ get: async () => undefined }),
    false,
    undefined,
    (count) => (plane += count) - count,
    held,
  );
  for (let index = 0; index < levels.length; index += 1) await source.ensureLevel(index);
  await source.retarget(() => true);
  return { source, held: test };
}

describe('what is under a point where a coarse level stands in', () => {
  // Sixteen pings in tiles of four, and a level of eight over them. Pings 3
  // and 4 are close, so the coarse cell before the first slot boundary
  // reaches past it, and is fitted back to it where it is drawn.
  const fineTimes = [0, 1, 2, 3, 3.1, 5, 6, 7, 8, 9, 10, 11, 11.2, 13, 14, 15];

  async function standingIn() {
    const uploader = new Uploader();
    const { source, held } = await pyramid(
      [fineTimes, coarsened(fineTimes)],
      1,
      host(uploader),
    );
    const layer = resolveLayers([{ channel: 0 }], {
      color: { colormap: 'viridis' },
      clim: [-80, -20],
      opacity: 1,
      filter: 'nearest',
    })[0];
    source.refresh([layer], [0]);
    for (let i = 0; i < 3; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      uploader.drain();
    }
    // Only the coarse level left, which is pinned: every slot stands on it.
    held.clock = 2;
    for (const tile of source.spare(performance.now() + 60_000, 1)) tile.release();
    return source;
  }

  it('names the coarse cell drawn there, as fitted to its slot', async () => {
    const source = await standingIn();
    const found = source.probe(3, 1.2, 0)!;
    expect(found.level).toBe(1);
    expect(found.ping).toBe(1);
    // Ending where the slot's last fine ping does, short of its own 3.275.
    expect(found.x).toEqual([1.5, (3 + 3.1) / 2]);
  });

  it('names the next coarse cell just past the slot boundary, which draws there', async () => {
    const source = await standingIn();
    const found = source.probe(3.2, 1.2, 0)!;
    expect(found.level).toBe(1);
    expect(found.ping).toBe(2);
    // Reaching back to the boundary from its own left edge, 3.275.
    expect(found.x).toEqual([(3 + 3.1) / 2, (4.05 + 6.5) / 2]);
  });
});

describe('geometry across a level change', () => {
  /** A pyramid of three levels over two channels, counting what it packs. */
  async function packing(fine: number[]) {
    const held = host(new Uploader());
    const packed: [number, number][] = [];
    (held as unknown as TestHost).layer = {
      setGeometry: (plane: number, channel: number) => packed.push([plane, channel]),
    };
    const middle = coarsened(fine);
    const { source, held: test } = await pyramid([fine, middle, coarsened(middle)], 2, held);
    source.uploadGeometry([0, 1]);
    const first = packed.length;
    test.levelChoice = 1;
    await source.retarget(() => true);
    packed.length = 0;
    source.uploadGeometry([0, 1]);
    return { first, after: packed };
  }

  it('repacks nothing where clipping to the slots moves no cell', async () => {
    const even = Array.from({ length: 16 }, (_, i) => i);
    const { first, after } = await packing(even);
    expect(first).toBe(6);
    expect(after).toEqual([]);
  });

  it('repacks only the levels whose cells the new target clips differently', async () => {
    const { after } = await packing([0, 1, 2, 3, 3.1, 5, 6, 7, 8, 9, 10, 11, 11.2, 13, 14, 15]);
    // Level 1 is drawn whole now it is the target, and level 2 is clipped to
    // its slots rather than to level 0's. Level 0 is unchanged.
    expect(after.map(([plane]) => plane).sort()).toEqual([1, 1, 2, 2]);
  });
});

describe('levels loaded while the view moves', () => {
  it('keeps each coarse level it loads, rather than letting one go for the next', async () => {
    const levels = [Array.from({ length: 64 }, (_, i) => i)];
    while (levels.length < 5) levels.push(coarsened(levels[levels.length - 1]));
    const { source, held } = await pyramid(levels);
    // Down to the target and the pinned coarsest, as a zoom out finds it.
    source.prune();
    expect(source.levelsHeld).toBe(2);

    // Level 2 arrives after level 1 the first time. Reloads come from memory.
    const read = source.store.level.bind(source.store);
    let late = true;
    source.store.level = async (index) => {
      if (index === 2 && late) {
        late = false;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return read(index);
    };

    held.motion = { velocity: 0, moving: true };
    let loads = 0;
    held.levelLoaded = () => {
      loads += 1;
      // A view reloading its levels forever never reaches a timeout.
      if (loads > 50) held.destroyed = true;
      source.refresh([], [0]);
      source.prune();
    };
    source.refresh([], [0]);
    source.prune();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(loads).toBe(2);
    expect(source.levelsHeld).toBe(4);
  });
});
