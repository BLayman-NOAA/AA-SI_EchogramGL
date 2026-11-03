import { describe, expect, it, vi } from 'vitest';

import { resolveLayers } from '../src/app/layers';
import { PieceSource, WINDOW_POINTS } from '../src/app/PieceSource';
import type { SourceHost } from '../src/app/Source';
import { parseSettings, serializeSettings, SETTINGS_VERSION } from '../src/app/settings';
import { ArrayCache } from '../src/data/cache';
import type { ChannelValues, LevelReader, Multiscales } from '../src/data/contract';
import type { Header, PieceSetSpec, PieceSpec } from '../src/data/pieces';
import { EchogramStore } from '../src/data/store';
import { Uploader } from '../src/data/uploader';

const SECOND = 1e9;
const START = 1_469_000_000 * SECOND;

// Each piece's header names which piece it is, and its store is a reader of
// zeros with pings across the piece's span, so nothing goes to the network.
vi.mock('../src/data/pieces', async (original) => {
  const actual = await original<typeof import('../src/data/pieces')>();
  return {
    ...actual,
    fetchJson: async (url: string) => fakeHeader(Number(url.match(/mount(\d+)$/)![1])),
    describedStore: async (header: Header) =>
      new EchogramStore(
        fakeMultiscales,
        undefined as never,
        undefined,
        fakeReader(Number(header.var.slice(2))),
      ),
  };
});

const fakeMultiscales: Multiscales = {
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

function fakeHeader(index: number): Header {
  return {
    var: `Sv${index}`,
    kind: 'sv',
    dims: ['channel', 'ping_time', 'range_sample'],
    order: { channel: 0, ping: 1, sample: 2 },
    shape: [2, 100, 20],
    chunks: [1, 100, 20],
    dtype: 'float32',
    channels: 2,
    pings: 100,
    samples: 20,
    dataType: 'Sv',
    verticalRef: 'depth',
    rangeVar: 'depth',
    gridded: false,
    hasGps: false,
    nodata: -9999,
    nodataThreshold: -5000,
    sidecars: {},
  };
}

function fakeReader(index: number): LevelReader {
  const pings = 100;
  const samples = 20;
  const start = START + index * 600 * SECOND;
  return {
    index: 0,
    entry: { path: '', factors: { ping: 1, sample: 1 } },
    valueName: 'Sv',
    channels: 2,
    pings,
    samples,
    async readWindow(_channel, rows, columns): Promise<ChannelValues> {
      const count = (rows[1] - rows[0]) * (columns[1] - columns[0]);
      return {
        data: new Uint16Array(count),
        pings: rows[1] - rows[0],
        samples: columns[1] - columns[0],
      };
    },
    async readChannel() {
      return this.readWindow(0, [0, pings], [0, samples]);
    },
    async readSidecar(name) {
      if (name !== 'ping_time') return undefined;
      return Float64Array.from({ length: pings }, (_, i) => start + i * 5 * SECOND);
    },
    async geometry() {
      return {
        rangeStart: new Float64Array(pings),
        rangeStep: new Float64Array(pings).fill(1),
      };
    },
  };
}

function piece(index: number, pings = 100): PieceSpec {
  const start = START + index * 600 * SECOND;
  return {
    id: `hash${index}`,
    label: `D20160725-T2${index}0000.raw`,
    start,
    end: start + 590 * SECOND,
    pings,
    channels: 2,
    samples: 20,
    bytes: 1000,
    header: `http://127.0.0.1:8000/api/describe/mount${index}`,
    store: `http://127.0.0.1:8000/mount/mount${index}/`,
  };
}

function spec(count: number, pings = 100): PieceSetSpec {
  return {
    name: 'file_mvbs',
    pieces: Array.from({ length: count }, (_, i) => piece(i, pings)),
  };
}

/** A host that records when the time origin is asked for. */
function host() {
  const asked: number[] = [];
  let epoch: number | undefined;
  const state = {
    context: { pool: { share: 1e9 } },
    viewport: undefined,
    xUnit: 'seconds',
    sourceCount: 1,
    epoch(first: number) {
      asked.push(first);
      epoch ??= first;
      return epoch;
    },
  };
  return { host: state as unknown as SourceHost, asked, set: (n: number) => (epoch = n) };
}

describe('a piece source', () => {
  it('does not place its pieces until the view settles its origin', () => {
    const { host: held, asked, set } = host();
    const source = new PieceSource('steps', spec(3), (n) => n, held);
    expect(asked).toHaveLength(0);
    expect(source.bounds()).toBeUndefined();
    // The view resets and another source sets the origin first.
    set(START - 60 * SECOND);
    source.place();
    const axis = source.windowAxis()!;
    expect(axis.centre[0]).toBe(60);
  });

  it('caps the axis a window is resolved against', () => {
    const { host: held } = host();
    const source = new PieceSource('steps', spec(50, 20_000), (n) => n, held);
    source.place();
    const axis = source.windowAxis()!;
    expect(axis.centre.length).toBeLessThanOrEqual(WINDOW_POINTS + 50);
    expect(axis.centre.length).toBeGreaterThan(WINDOW_POINTS / 2);
    // Still spans every piece, first ping to last.
    expect(axis.centre[0]).toBe(0);
    expect(axis.centre[axis.centre.length - 1]).toBe(49 * 600 + 590);
  });

  it('has no context until it has prepared', () => {
    const { host: held } = host();
    expect(new PieceSource('steps', spec(1), (n) => n, held).context).toBeUndefined();
  });

  it('says how to open it again', () => {
    const { host: held } = host();
    const given = spec(2);
    const setting = new PieceSource('steps', given, (n) => n, held).setting();
    expect(setting).toEqual({ id: 'steps', spec: given });
  });
});

/** A host whose pieces open and draw, with a viewport a test can move. */
function drawingHost() {
  let epoch: number | undefined;
  const state = {
    context: {
      pool: { share: 1e9, inUse: 0, acquire: () => ({}), release() {} },
      tiles: new ArrayCache({ budget: 1e9 }),
      device: { queue: { writeTexture() {} } },
      limits: { maxTextureDimension2D: 8192 },
    },
    decode: undefined,
    uploader: new Uploader(),
    layer: undefined,
    viewport: undefined as unknown,
    xUnit: 'seconds',
    yUnit: 'meters',
    levelChoice: 'auto',
    pixelsPerPing: 2,
    generation: 0,
    clock: 1,
    destroyed: false,
    motion: { velocity: 0, moving: false },
    sourceCount: 1,
    epoch(first: number) {
      epoch ??= first;
      return epoch;
    },
    levelLoaded() {},
    onError(error: unknown) {
      throw error;
    },
  };
  const look = (x: [number, number]) => {
    state.viewport = { x, y: [0, 20], panel: { width: 800, height: 600 } };
  };
  return { host: state as unknown as SourceHost, look };
}

describe('a piece source with nothing in view', () => {
  const layer = resolveLayers([{ channel: 0 }], {
    color: { colormap: 'viridis' },
    clim: [-80, -20],
    opacity: 1,
    filter: 'nearest',
  })[0];

  it('keeps a piece open, so it can still say what it holds', async () => {
    const { host: held, look } = drawingHost();
    const source = new PieceSource('steps', spec(3), (n) => n, held);
    await source.prepare();
    // A view on a stretch of time none of the pieces cover.
    look([100_000, 100_600]);
    await source.retarget(() => true);
    source.refresh([layer], [0]);
    source.prune();
    expect(source.state).toBeDefined();
    expect(source.someState).toBeDefined();
    expect(source.bounds()).toBeDefined();
  });

  it('still closes the pieces the view has left', async () => {
    const { host: held, look } = drawingHost();
    const source = new PieceSource('steps', spec(3), (n) => n, held);
    await source.prepare();
    look([0, 590]);
    await source.retarget(() => true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    look([100_000, 100_600]);
    await source.retarget(() => true);
    source.prune();
    // The first piece goes; the middle one, which prepare opened, stays.
    expect(source.status.levelsHeld).toBe(1);
  });
});

describe('settings with a resolved step', () => {
  const settings = {
    version: SETTINGS_VERSION,
    sources: [
      { id: 'survey_echogram_store', store: 'http://127.0.0.1:8000/mount/abc/' },
      { id: 'file_mvbs', spec: spec(2) },
    ],
    layers: [{ id: 'a', source: 'file_mvbs', channel: 0 }],
    level: 'auto' as const,
    pixelsPerPing: 2,
    colormap: 'viridis',
    filter: 'nearest' as const,
    xUnit: 'datetime',
    yUnit: 'meters',
    aspect: { mode: 'free' as const, exaggeration: 1 },
  };

  it('carries the step so a second window can open it', () => {
    const back = parseSettings(serializeSettings(settings));
    expect(back.sources).toHaveLength(2);
    expect(back.sources![1].spec!.pieces).toHaveLength(2);
    expect(back.sources![0].store).toBe(settings.sources[0].store);
  });

  it('drops a step that is not whole', () => {
    const broken = { ...settings, sources: [{ id: 'x', spec: { server: 1 } }] };
    expect(parseSettings(JSON.stringify(broken)).sources).toBeUndefined();
  });
});
