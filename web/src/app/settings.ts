/**
 * A view's configuration as a plain object.
 *
 * What a second window is handed, what a saved workspace holds, and what a
 * host application stores when it closes a panel. Plain JSON: no class, no
 * function, no typed array, so it survives structuredClone, a BroadcastChannel
 * and localStorage without a custom serializer.
 *
 * Deliberately not everything the view knows. The store URL, the layers, the
 * units and the window are configuration. The level being drawn, what is
 * resident and how many tiles are in flight are answers, and a second window
 * given those would be told what to conclude rather than what to look at.
 *
 * The version field is not decoration. Layer fields have already changed once
 * this project (a ratio transform came and went) and a configuration written by
 * an older build has to either upgrade or be refused, never be half applied.
 */

import { type PieceSetSpec, isPieceSet } from '../data/pieces';
import { type LayerSpec, positionalNodata } from './layers';
import type { AspectMode } from './viewport';

/**
 * Bumped when a field changes meaning, not when one is added.
 *
 * 2: a layer's `nodata` is there only where it was chosen. Version 1 wrote
 * what every layer resolved to, the positional default included.
 */
export const SETTINGS_VERSION = 2;

export interface ViewSettings {
  version: number;
  /** Where the store is, so a second window opens the same data. */
  store?: string;
  /**
   * Every source, where there is more than one or the one there is was not
   * opened as `store`. Layers say which they read by id.
   */
  sources?: SourceSetting[];
  layers: LayerSpec[];
  level: number | 'auto';
  pixelsPerPing: number;
  colormap: string;
  filter: 'nearest' | 'linear';
  /** Color of cells that hold no value, as #rrggbb. Absent means the default. */
  nodataColor?: string;
  xUnit: string;
  yUnit: string;
  aspect: { mode: AspectMode; exaggeration: number };
  /** The viewport, in the units named above. */
  window?: { x: [number, number]; y: [number, number] };
}

/**
 * One source of a view: the id layers name it by, and how to open it again.
 * A store by its URL, or a set of described datasets by its spec.
 */
export interface SourceSetting {
  id: string;
  store?: string;
  spec?: PieceSetSpec;
}

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsError';
  }
}

/** Round trip a settings object, so a caller never shares mutable state. */
export function copySettings(settings: ViewSettings): ViewSettings {
  return {
    ...settings,
    sources: settings.sources?.map((source) => ({
      ...source,
      spec: source.spec ? structuredClone(source.spec) : undefined,
    })),
    layers: settings.layers.map((layer) => ({
      ...layer,
      clim: layer.clim ? ([...layer.clim] as [number, number]) : undefined,
      color: layer.color ? copyColor(layer.color) : undefined,
    })),
    aspect: { ...settings.aspect },
    window: settings.window
      ? { x: [...settings.window.x], y: [...settings.window.y] }
      : undefined,
  };
}

export function serializeSettings(settings: ViewSettings): string {
  return JSON.stringify({ ...settings, version: SETTINGS_VERSION });
}

/**
 * Read a settings object back, or say why it cannot be.
 *
 * Rejects rather than repairs. A configuration missing its layers is not a
 * configuration with no layers: it is a different shape, and applying the half
 * that parsed would leave a view whose controls disagree with its picture.
 */
export function parseSettings(text: string | unknown): ViewSettings {
  let raw: unknown;
  if (typeof text === 'string') {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new SettingsError('settings are not JSON');
    }
  } else {
    raw = text;
  }

  if (!raw || typeof raw !== 'object') throw new SettingsError('settings are not an object');
  const found = raw as Partial<ViewSettings>;

  if (typeof found.version !== 'number') {
    throw new SettingsError('settings carry no version, so they cannot be read safely');
  }
  if (found.version > SETTINGS_VERSION) {
    throw new SettingsError(
      `settings are version ${found.version} and this build reads ${SETTINGS_VERSION}. ` +
        'They were written by a newer viewer.',
    );
  }
  if (!Array.isArray(found.layers)) {
    throw new SettingsError('settings carry no layer stack');
  }

  return upgrade({
    version: found.version,
    store: typeof found.store === 'string' ? found.store : undefined,
    sources: sourceList(found.sources),
    layers: found.layers as LayerSpec[],
    level: found.level === 'auto' || typeof found.level === 'number' ? found.level : 'auto',
    pixelsPerPing: number(found.pixelsPerPing, 2),
    colormap: typeof found.colormap === 'string' ? found.colormap : 'viridis',
    filter: found.filter === 'linear' ? 'linear' : 'nearest',
    nodataColor:
      typeof found.nodataColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(found.nodataColor)
        ? found.nodataColor
        : undefined,
    xUnit: typeof found.xUnit === 'string' ? found.xUnit : 'pings',
    yUnit: typeof found.yUnit === 'string' ? found.yUnit : 'range',
    aspect: {
      mode: (found.aspect?.mode ?? 'fit') as AspectMode,
      exaggeration: number(found.aspect?.exaggeration, 1),
    },
    window: extent(found.window),
  });
}

/**
 * Bring an older settings object up to date.
 *
 * A version older than the current one is upgraded here or it is refused
 * above. There is no third path where it is applied as it stands.
 *
 * From version 1, a layer's `nodata` that is its positional default is taken
 * as that default rather than as a choice. Version 1 cannot tell the two
 * apart, and taking it as chosen would have a bottom layer moved up go on
 * painting over everything under it.
 */
function upgrade(settings: ViewSettings): ViewSettings {
  const layers =
    settings.version < 2
      ? settings.layers.map((layer, index) => {
          if (layer.nodata !== positionalNodata(index)) return layer;
          const { nodata: _, ...rest } = layer;
          return rest;
        })
      : settings.layers;
  return { ...settings, layers, version: SETTINGS_VERSION };
}

function sourceList(value: unknown): SourceSetting[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: SourceSetting[] = [];
  for (const item of value as Partial<SourceSetting>[]) {
    if (!item || typeof item.id !== 'string') continue;
    if (typeof item.store === 'string') {
      found.push({ id: item.id, store: item.store });
    } else if (isPieceSet(item.spec)) {
      found.push({ id: item.id, spec: item.spec });
    }
  }
  return found.length ? found : undefined;
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function extent(value: unknown): ViewSettings['window'] {
  if (!value || typeof value !== 'object') return undefined;
  const found = value as { x?: unknown; y?: unknown };
  const x = pair(found.x);
  const y = pair(found.y);
  return x && y ? { x, y } : undefined;
}

function pair(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [low, high] = value;
  if (typeof low !== 'number' || typeof high !== 'number') return undefined;
  if (!Number.isFinite(low) || !Number.isFinite(high)) return undefined;
  return [low, high];
}

function copyColor(color: NonNullable<LayerSpec['color']>): NonNullable<LayerSpec['color']> {
  if ('tint' in color) return { tint: [...color.tint] as [number, number, number] };
  return { ...color };
}
