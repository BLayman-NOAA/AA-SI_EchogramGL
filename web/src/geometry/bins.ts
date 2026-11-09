/**
 * Cells labelled by the start of their bin, drawn where the bin is.
 *
 * echopype labels an MVBS bin by its start in time and in depth, while the
 * viewer centres a cell on its label. Drawn as stored, every cell would sit
 * half a bin early and half a bin shallow against anything carrying true
 * time and depth, such as a line. These move the labels to the bin centres
 * before a level's axis and geometry are built, and leave the store alone.
 */

import type { ChannelGeometry } from '../data/store';
import { type TimeLimits, medianSpacing } from './coords';

/** What says how a dataset's cells are labelled. */
export interface BinLabelling {
  dataType: string;
  binLabel?: 'start' | 'centre';
}

/**
 * Whether cells are labelled by their start.
 *
 * A described dataset says so. A pyramid written without the field is taken
 * to be start labelled when it is MVBS.
 */
export function startLabelled(meta: BinLabelling): boolean {
  if (meta.binLabel !== undefined) return meta.binLabel === 'start';
  return meta.dataType === 'MVBS';
}

/**
 * Nanoseconds to add to every ping time so each cell is centred on its bin.
 *
 * Half the base level's spacing. A coarser level stores the midpoint of the
 * first and last label of each block, which is still half a base bin early,
 * so its spacing is divided by the factor first.
 */
export function binEdgeShift(meta: BinLabelling, pingTime: Float64Array, factor = 1): number {
  if (!startLabelled(meta) || pingTime.length < 2) return 0;
  return medianSpacing(pingTime) / factor / 2;
}

/** Ping times moved by a shift; the same array when there is none. */
export function shiftTimes(pingTime: Float64Array, shiftNs: number): Float64Array {
  if (!shiftNs) return pingTime;
  return Float64Array.from(pingTime, (t) => t + shiftNs);
}

/** Each ping's first sample moved half a step deeper, when `on`. */
export function shiftVertical<T extends ChannelGeometry>(geometry: T, on: boolean): T {
  if (!on) return geometry;
  const rangeStart = Float64Array.from(
    geometry.rangeStart,
    (start, i) => start + geometry.rangeStep[i] / 2,
  );
  return { ...geometry, rangeStart };
}

/**
 * Seams moved with the cells, so the last cell of one piece still meets the
 * first of the next.
 */
export function shiftLimits(
  limits: TimeLimits | undefined,
  shiftNs: number,
): TimeLimits | undefined {
  if (!limits || !shiftNs) return limits;
  return {
    start: limits.start === undefined ? undefined : limits.start + shiftNs,
    end: limits.end === undefined ? undefined : limits.end + shiftNs,
  };
}
