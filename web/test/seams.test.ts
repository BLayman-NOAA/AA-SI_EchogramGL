import { describe, expect, it } from 'vitest';

import { shiftLimits, shiftTimes } from '../src/geometry/bins';
import { type XAxisValues, buildXAxis, clipEdges } from '../src/geometry/coords';
import { type CellEdges, clipToSlots } from '../src/geometry/levels';
import { seamLimits } from '../src/geometry/pieces';

/** Ping times in nanoseconds from times in seconds. */
function nanos(...seconds: number[]): Float64Array {
  return Float64Array.from(seconds, (s) => s * 1e9);
}

function run(start: number, count: number, step = 1): number[] {
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/** Lay datasets side by side the way a piece source does. */
function laidOut(datasets: Float64Array[], clipped = true): XAxisValues[] {
  const limits = seamLimits(
    datasets.map((pingTime) => ({ start: pingTime[0], end: pingTime[pingTime.length - 1] })),
  );
  const epoch = Math.min(...datasets.map((pingTime) => pingTime[0]));
  return datasets.map((pingTime, i) =>
    buildXAxis('seconds', { pingTime, epoch, limits: clipped ? limits[i] : undefined }),
  );
}

/** Whether any two cells with width overlap, across every axis given. */
function overlapping(axes: CellEdges[]): boolean {
  const cells = axes
    .flatMap((axis) => Array.from(axis.left, (left, i) => [left, axis.right[i]]))
    .filter(([left, right]) => right > left)
    .sort((a, b) => a[0] - b[0]);
  return cells.some((cell, i) => i > 0 && cells[i - 1][1] > cell[0] + 1e-9);
}

describe('seams between datasets', () => {
  it('puts each seam halfway between one last ping and the next first', () => {
    const limits = seamLimits([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
      { start: 31, end: 40 },
    ]);
    expect(limits).toEqual([{ end: 15 }, { start: 15, end: 30.5 }, { start: 30.5 }]);
  });

  it('clips edge cells of abutting datasets at the seam', () => {
    // One second pings, then two second pings. The second dataset's first cell
    // mirrors its own spacing and would reach back a full second, over the
    // first dataset's last cell.
    const datasets = [nanos(...run(0, 10)), nanos(...run(10, 10, 2))];
    expect(overlapping(laidOut(datasets, false))).toBe(true);

    const [a, b] = laidOut(datasets);
    expect(overlapping([a, b])).toBe(false);
    expect(Math.max(...a.right)).toBe(9.5);
    expect(b.left[0]).toBe(9.5);
  });

  it('draws only its own side of the midpoint where datasets overlap in time', () => {
    const datasets = [nanos(...run(0, 10)), nanos(...run(7, 10))];
    const [a, b] = laidOut(datasets);
    const seam = 8;
    expect(overlapping([a, b])).toBe(false);
    expect(Math.max(...a.right)).toBeLessThanOrEqual(seam);
    expect(Math.min(...b.left)).toBeGreaterThanOrEqual(seam);
    // Pings past the seam keep their place and draw nothing.
    expect(a.right[9] - a.left[9]).toBe(0);
    expect(b.right[0] - b.left[0]).toBe(0);
  });

  it('leaves a gap between datasets as it was', () => {
    const datasets = [nanos(...run(0, 10)), nanos(...run(30, 10))];
    const clipped = laidOut(datasets);
    const plain = laidOut(datasets, false);
    expect(overlapping(clipped)).toBe(false);
    expect(clipped[0].right).toEqual(plain[0].right);
    expect(clipped[1].left).toEqual(plain[1].left);
  });

  it('never lets a dataset inside an earlier one draw over a third', () => {
    const datasets = [nanos(...run(0, 101)), nanos(...run(10, 11)), nanos(...run(30, 11))];
    expect(overlapping(laidOut(datasets))).toBe(false);
  });

  it('keeps drawing a dataset past one that lies inside it', () => {
    const datasets = [nanos(...run(0, 101)), nanos(...run(40, 11)), nanos(...run(100, 101))];
    const [a, ...others] = laidOut(datasets);
    const plain = laidOut(datasets, false)[0];
    expect(overlapping([a, ...others])).toBe(false);
    for (let i = 0; i < a.left.length; i += 1) {
      const cell: CellEdges = {
        left: Float64Array.of(plain.left[i]),
        right: Float64Array.of(plain.right[i]),
      };
      if (others.some((other) => overlapping([cell, other]))) continue;
      expect(a.right[i] - a.left[i]).toBeGreaterThan(0);
    }
    expect(
      seamLimits([
        { start: 0, end: 100 },
        { start: 40, end: 50 },
        { start: 100, end: 200 },
      ]),
    ).toEqual([{ end: 100 }, { start: 70, end: 70 }, { start: 100 }]);
  });

  it('leaves an index axis alone', () => {
    const pingTime = nanos(...run(10, 10, 2));
    const limits = { start: 10.5e9, end: 20e9 };
    const plain = buildXAxis('pings', { pingTime });
    const limited = buildXAxis('pings', { pingTime, limits });
    expect(limited.left).toEqual(plain.left);
    expect(limited.right).toEqual(plain.right);
  });

  it('collapses a cell wholly outside the limits onto them', () => {
    const left = Float64Array.from([0, 1, 2]);
    const right = Float64Array.from([1, 2, 3]);
    clipEdges(left, right, 1.5, 2.5);
    expect(Array.from(left)).toEqual([1.5, 1.5, 2]);
    expect(Array.from(right)).toEqual([1.5, 2, 2.5]);
  });
});

describe('seams between start labelled datasets', () => {
  // Ten second bins labelled by their start, as echopype's MVBS is, in two
  // abutting pieces. Both move half a bin, and so do the seams between them.
  const half = 5e9;
  const pieces = [nanos(...run(0, 10, 10)), nanos(...run(100, 10, 10))];
  const limits = seamLimits(
    pieces.map((pingTime) => ({ start: pingTime[0], end: pingTime[pingTime.length - 1] })),
  );

  function shifted(moveLimits: boolean): XAxisValues[] {
    return pieces.map((pingTime, i) =>
      buildXAxis('seconds', {
        pingTime: shiftTimes(pingTime, half),
        epoch: pieces[0][0],
        limits: moveLimits ? shiftLimits(limits[i], half) : limits[i],
      }),
    );
  }

  it('meets at the shifted seam with neither overlap nor gap', () => {
    const [a, b] = shifted(true);
    expect(overlapping([a, b])).toBe(false);
    expect(Math.max(...a.right)).toBe(100);
    expect(b.left[0]).toBe(100);
    expect(a.left[0]).toBe(0);
  });

  it('opens half a bin of gap when the seam stays where it was', () => {
    const [a, b] = shifted(false);
    expect(Math.max(...a.right)).toBe(95);
    expect(b.left[0]).toBe(100);
  });
});

describe('a coarse tile standing in for a slot', () => {
  // Sixteen fine pings in tiles of four, and a level of eight pings over them,
  // each the mean time of the two it merges. Pings 4 and 5 are far apart, so
  // the coarse cell before the first slot boundary reaches past it.
  const fineTimes = [0, 1, 2, 3, 3.1, 5, 6, 7, 8, 9, 10, 11, 11.2, 13, 14, 15];
  const coarseTimes = run(0, 8).map((i) => (fineTimes[2 * i] + fineTimes[2 * i + 1]) / 2);
  const fine = buildXAxis('seconds', { pingTime: nanos(...fineTimes), epoch: 0 });
  const coarse = buildXAxis('seconds', { pingTime: nanos(...coarseTimes), epoch: 0 });
  const tilePings = 4;
  const ratio = 2;

  /** Cells of one slot, from a level drawing it with this many pings a slot. */
  function slot(edges: CellEdges, index: number, perSlot: number): CellEdges {
    const from = index * perSlot;
    return {
      left: edges.left.slice(from, from + perSlot),
      right: edges.right.slice(from, from + perSlot),
    };
  }

  it('reaches into the next slot when drawn from its own axis', () => {
    expect(overlapping([slot(coarse, 0, 2), slot(fine, 1, 4)])).toBe(true);
  });

  it('stays inside its slot once clipped', () => {
    const clipped = clipToSlots(coarse, fine, ratio, tilePings);
    for (let index = 0; index < 4; index += 1) {
      const own = slot(clipped, index, 2);
      for (const other of [index - 1, index + 1]) {
        if (other < 0 || other > 3) continue;
        expect(overlapping([own, slot(fine, other, 4)])).toBe(false);
      }
    }
    // Neighbouring stand ins from the same level do not overlap either.
    expect(overlapping([clipped])).toBe(false);
    expect(clipped.right[1]).toBe(fine.left[4]);
  });

  it('comes back unclipped where the level cannot stand in', () => {
    const clipped = clipToSlots(coarse, fine, 3, tilePings);
    expect(clipped.left).toEqual(coarse.left);
    expect(clipped.right).toEqual(coarse.right);
  });
});

describe('slots drawn from different levels', () => {
  // The coarse cell at the first boundary reaches past it, the one at the
  // third stops short of it, and the second meets it.
  const fineTimes = [0, 1, 2, 3, 3.1, 5, 6, 7, 8, 9, 10, 11, 13, 13.1, 14, 15];
  const coarseTimes = run(0, 8).map((i) => (fineTimes[2 * i] + fineTimes[2 * i + 1]) / 2);
  const fine = buildXAxis('seconds', { pingTime: nanos(...fineTimes), epoch: 0 });
  const coarse = buildXAxis('seconds', { pingTime: nanos(...coarseTimes), epoch: 0 });
  const standIn = clipToSlots(coarse, fine, 2, 4);

  /** What the slots draw, each from the target or from the coarse level. */
  function drawn(levels: ('fine' | 'coarse')[]): CellEdges[] {
    return levels.map((level, index) => {
      const [edges, perSlot] = level === 'fine' ? [fine, 4] : [standIn, 2];
      const from = index * perSlot;
      return {
        left: edges.left.slice(from, from + perSlot),
        right: edges.right.slice(from, from + perSlot),
      };
    });
  }

  /** The stretches covered, touching cells merged. */
  function covered(axes: CellEdges[]): [number, number][] {
    const cells = axes
      .flatMap((axis) => Array.from(axis.left, (left, i) => [left, axis.right[i]]))
      .filter(([left, right]) => right > left)
      .sort((a, b) => a[0] - b[0]);
    const spans: [number, number][] = [];
    for (const [left, right] of cells) {
      const last = spans[spans.length - 1];
      if (last && left <= last[1] + 1e-9) last[1] = Math.max(last[1], right);
      else spans.push([left, right]);
    }
    return spans;
  }

  /**
   * Every slot drawn once and nothing missed: no overlap, one unbroken
   * stretch, and each slot reaching the boundaries with its neighbours
   * exactly where the target's own cells do. The two ends of the survey are
   * no boundary, so each level keeps its own there.
   */
  function expectExact(levels: ('fine' | 'coarse')[]) {
    const slots = drawn(levels);
    expect(overlapping(slots)).toBe(false);
    expect(covered(slots)).toHaveLength(1);
    slots.forEach((slot, index) => {
      const [span] = covered([slot]);
      if (index > 0) expect(span[0]).toBe(fine.left[index * 4]);
      if (index < slots.length - 1) expect(span[1]).toBe(fine.right[index * 4 + 3]);
    });
  }

  it('covers every slot once when all stand in from the same level', () => {
    expectExact(['coarse', 'coarse', 'coarse', 'coarse']);
  });

  it('meets the target at every boundary where the levels alternate', () => {
    expectExact(['coarse', 'fine', 'coarse', 'fine']);
    expectExact(['fine', 'coarse', 'fine', 'coarse']);
    expectExact(['coarse', 'coarse', 'fine', 'fine']);
  });
});
