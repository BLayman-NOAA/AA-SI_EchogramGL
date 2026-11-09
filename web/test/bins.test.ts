import { describe, expect, it } from 'vitest';

import {
  binEdgeShift,
  shiftLimits,
  shiftTimes,
  shiftVertical,
  startLabelled,
} from '../src/geometry/bins';

const SECOND = 1e9;

/** Bin labels every `bin` seconds from zero, in nanoseconds. */
function labels(count: number, bin = 10): Float64Array {
  return Float64Array.from({ length: count }, (_, i) => i * bin * SECOND);
}

describe('which cells are labelled by their start', () => {
  it('takes what a described dataset says, whatever its data type', () => {
    expect(startLabelled({ dataType: 'MVBS', binLabel: 'start' })).toBe(true);
    expect(startLabelled({ dataType: 'MVBS', binLabel: 'centre' })).toBe(false);
    expect(startLabelled({ dataType: 'Sv', binLabel: 'start' })).toBe(true);
  });

  it('keys a pyramid without the field on its data type', () => {
    expect(startLabelled({ dataType: 'MVBS' })).toBe(true);
    expect(startLabelled({ dataType: 'Sv' })).toBe(false);
    expect(startLabelled({ dataType: 'Cluster-MVBS' })).toBe(false);
  });
});

describe('the shift to a bin centre', () => {
  it('is half the median spacing for start labelled cells', () => {
    const shift = binEdgeShift({ dataType: 'MVBS', binLabel: 'start' }, labels(12));
    expect(shift).toBe(5 * SECOND);
  });

  it('is still half a base bin at a coarser level', () => {
    // A level merging four bins stores the midpoint of the first and last
    // label of each block, so its spacing is four bins and its offset half one.
    const base = labels(16);
    const coarse = Float64Array.from({ length: 4 }, (_, j) => (base[4 * j] + base[4 * j + 3]) / 2);
    const shift = binEdgeShift({ dataType: 'MVBS' }, coarse, 4);
    expect(shift).toBe(5 * SECOND);
    expect(coarse[0] + shift).toBe((base[0] + base[3]) / 2 + 5 * SECOND);
  });

  it('is zero for centre labelled cells, and for one ping', () => {
    expect(binEdgeShift({ dataType: 'MVBS', binLabel: 'centre' }, labels(12))).toBe(0);
    expect(binEdgeShift({ dataType: 'Sv' }, labels(12))).toBe(0);
    expect(binEdgeShift({ dataType: 'MVBS' }, labels(1))).toBe(0);
  });

  it('moves every time and leaves the input alone', () => {
    const times = labels(3);
    const shifted = shiftTimes(times, 5 * SECOND);
    expect(Array.from(shifted)).toEqual([5, 15, 25].map((s) => s * SECOND));
    expect(times[0]).toBe(0);
    expect(shiftTimes(times, 0)).toBe(times);
  });

  it('moves each start half a step deeper and keeps the steps', () => {
    const geometry = {
      rangeStart: Float64Array.from([0, 1]),
      rangeStep: Float64Array.from([0.5, 2]),
    };
    const shifted = shiftVertical(geometry, true);
    expect(Array.from(shifted.rangeStart)).toEqual([0.25, 2]);
    expect(shifted.rangeStep).toBe(geometry.rangeStep);
    expect(shiftVertical(geometry, false)).toBe(geometry);
  });

  it('moves both limits, and only those given', () => {
    expect(shiftLimits({ start: 10, end: 20 }, 5)).toEqual({ start: 15, end: 25 });
    expect(shiftLimits({ end: 20 }, 5)).toEqual({ end: 25 });
    expect(shiftLimits(undefined, 5)).toBeUndefined();
    const limits = { start: 1 };
    expect(shiftLimits(limits, 0)).toBe(limits);
  });
});
