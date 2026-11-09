import { describe, expect, it, vi } from 'vitest';

import {
  type LineContext,
  type LineSpec,
  drawnLines,
  lineProblems,
  packLine,
  probeLines,
  segmentsOf,
} from '../src/app/lines';
import { StoreError } from '../src/data/contract';
import { fetchLine, lineData } from '../src/data/lines';

const SECOND = 1e9;
const START = 1_469_000_000 * SECOND;

function spec(overrides: Partial<LineSpec> = {}): LineSpec {
  return {
    id: 'fit#a',
    label: 'dive_fit',
    pingTime: Float64Array.from({ length: 5 }, (_, i) => START + i * 10 * SECOND),
    value: Float64Array.from([10, 11, NaN, 13, 14]),
    verticalRef: 'depth',
    color: '#e040fb',
    width: 2,
    opacity: 1,
    visible: true,
    ...overrides,
  };
}

const drawable: LineContext = { xUnit: 'datetime', yUnit: 'meters', verticalRef: 'depth' };

describe('a line payload', () => {
  it('reads null as NaN', () => {
    const line = lineData({
      name: 'dive_fit',
      longName: null,
      units: 'm',
      verticalReference: 'range',
      pingTime: [1, 2, 3],
      value: [5, null, 7],
    });
    expect(line.verticalRef).toBe('range');
    expect(Array.from(line.pingTime)).toEqual([1, 2, 3]);
    expect(line.value[0]).toBe(5);
    expect(Number.isNaN(line.value[1])).toBe(true);
    expect(line.value).toHaveLength(line.pingTime.length);
  });

  it('refuses times and values of different lengths', () => {
    expect(() =>
      lineData({
        name: 'x',
        longName: null,
        units: null,
        verticalReference: 'depth',
        pingTime: [1, 2],
        value: [1],
      }),
    ).toThrow(/2 times and 1 values/);
  });

  it("carries the server's status and message on an error", async () => {
    const body = JSON.stringify({ error: 'not_found', message: "no variable 'dive_fit'" });
    vi.stubGlobal('fetch', async () => new Response(body, { status: 404 }));
    try {
      const error = await fetchLine('/api/line/m1/dive_fit').catch((caught) => caught);
      expect(error).toBeInstanceOf(StoreError);
      expect(error).toMatchObject({
        message: 'not_found',
        status: 404,
        detail: "no variable 'dive_fit'",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('when a line is drawn', () => {
  it('draws on a time axis against metres with the same reference', () => {
    expect(lineProblems([spec()], drawable).size).toBe(0);
    expect(lineProblems([spec()], { ...drawable, xUnit: 'seconds' }).size).toBe(0);
    expect(drawnLines([spec()], drawable)).toHaveLength(1);
  });

  it('hides a line off a time axis and says why', () => {
    const problems = lineProblems([spec()], { ...drawable, xUnit: 'pings' });
    expect(problems.get('fit#a')).toBe(
      'dive_fit is hidden: lines are drawn on a time axis, and x is pings',
    );
    expect(drawnLines([spec()], { ...drawable, xUnit: 'pings' })).toEqual([]);
  });

  it('hides a line when y is not in metres', () => {
    const problems = lineProblems([spec()], { ...drawable, yUnit: 'range_sample' });
    expect(problems.get('fit#a')).toBe(
      'dive_fit is hidden: lines are drawn in metres, and y is range_sample',
    );
  });

  it('hides a line referenced elsewhere than the echogram', () => {
    const problems = lineProblems([spec({ verticalRef: 'range' })], drawable);
    expect(problems.get('fit#a')).toBe(
      'dive_fit is hidden: it is referenced to the transducer and the echogram is drawn in depth',
    );
    const surface = lineProblems([spec()], { ...drawable, verticalRef: 'range' });
    expect(surface.get('fit#a')).toContain('referenced to the surface');
  });

  it('names a line by its id without a label, and says nothing of one not shown', () => {
    const problems = lineProblems([spec({ label: undefined })], { ...drawable, xUnit: 'pings' });
    expect(problems.get('fit#a')).toMatch(/^fit#a is hidden/);
    const hidden = spec({ visible: false });
    expect(lineProblems([hidden], { ...drawable, xUnit: 'pings' }).size).toBe(0);
    expect(drawnLines([hidden], drawable)).toEqual([]);
  });
});

describe('packing a line', () => {
  it('puts points in seconds from the epoch and metres, NaN kept', () => {
    const points = packLine(spec(), START - 10 * SECOND);
    expect(Array.from(points.slice(0, 4))).toEqual([10, 10, 20, 11]);
    expect(points[4]).toBe(30);
    expect(Number.isNaN(points[5])).toBe(true);
    expect(points).toHaveLength(10);
  });

  it('breaks the polyline at a NaN', () => {
    expect(segmentsOf(packLine(spec(), START))).toBe(2);
    const whole = spec({ value: Float64Array.from([1, 2, 3, 4, 5]) });
    expect(segmentsOf(packLine(whole, START))).toBe(4);
    const lone = spec({ value: Float64Array.from([1, NaN, 3, NaN, 5]) });
    expect(segmentsOf(packLine(lone, START))).toBe(0);
  });
});

describe('a line under the cursor', () => {
  it('finds the nearest point within one spacing', () => {
    const [found] = probeLines([spec()], START + 12 * SECOND);
    expect(found).toEqual({ id: 'fit#a', label: 'dive_fit', value: 11, verticalRef: 'depth' });
    expect(probeLines([spec()], START + 49 * SECOND)[0].value).toBe(14);
  });

  it('finds nothing past one spacing of either end', () => {
    expect(probeLines([spec()], START - 11 * SECOND)).toEqual([]);
    expect(probeLines([spec()], START + 51 * SECOND)).toEqual([]);
  });

  it('reads within the spacing it is given for a line', () => {
    const spacings = new Map([['fit#a', 30 * SECOND]]);
    expect(probeLines([spec()], START + 51 * SECOND, spacings)[0].value).toBe(14);
    expect(probeLines([spec()], START + 81 * SECOND, spacings)).toEqual([]);
  });

  it('reports no value at a gap', () => {
    const [found] = probeLines([spec()], START + 21 * SECOND);
    expect(found.value).toBeNull();
  });

  it('keeps one of several pieces sharing a label, the one with a value', () => {
    const later = spec({
      id: 'fit#b',
      pingTime: Float64Array.from({ length: 5 }, (_, i) => START + (60 + i * 10) * SECOND),
    });
    const early = probeLines([spec(), later], START + 10 * SECOND);
    expect(early.map((line) => line.id)).toEqual(['fit#a']);
    const late = probeLines([spec(), later], START + 70 * SECOND);
    expect(late.map((line) => line.id)).toEqual(['fit#b']);
    const other = spec({ id: 'band#a', label: 'dive_u99' });
    expect(probeLines([spec(), other], START + 10 * SECOND)).toHaveLength(2);
  });
});
