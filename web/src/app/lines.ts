/**
 * Lines drawn over the value layers.
 *
 * A line is a depth along time, so it has a place only on a time axis against
 * metres measured from the same reference as the echogram. Under any other
 * axes it is hidden and the view says why, rather than drawing it somewhere
 * meaningless or dropping it quietly. Everything here is pure, so the rules
 * are asserted without a device.
 */

import type { XUnit, YUnit } from '../geometry/axes';
import { medianSpacing } from '../geometry/coords';

/** One line as a host hands it to the view. */
export interface LineSpec {
  id: string;
  /** What the readout and warnings call it; the id when absent. */
  label?: string;
  /** Nanoseconds since 1970. */
  pingTime: Float64Array;
  /** Metres; NaN breaks the line. */
  value: Float64Array;
  /** Depth from the surface, or range from the transducer. */
  verticalRef: 'depth' | 'range';
  /** `#rrggbb`. */
  color: string;
  /** Device pixels. */
  width: number;
  opacity: number;
  visible: boolean;
}

/** The axes a line is drawn against, and the echogram's vertical reference. */
export interface LineContext {
  xUnit: XUnit;
  yUnit: YUnit;
  verticalRef: string | undefined;
}

/** What a line under the cursor reads. */
export interface ProbeLine {
  id: string;
  label: string;
  /** Metres, or null where the line has a gap. */
  value: number | null;
  verticalRef: string;
}

const TIME_UNITS: XUnit[] = ['datetime', 'seconds'];

const REFERENCES: Record<string, string> = { depth: 'surface', range: 'transducer' };

/** Why each visible line is not drawn, by id; a line absent from it is drawn. */
export function lineProblems(specs: LineSpec[], context: LineContext): Map<string, string> {
  const problems = new Map<string, string>();
  for (const spec of specs) {
    if (!spec.visible) continue;
    const problem = problemOf(spec, context);
    if (problem) problems.set(spec.id, `${spec.label ?? spec.id} is hidden: ${problem}`);
  }
  return problems;
}

function problemOf(spec: LineSpec, context: LineContext): string | undefined {
  if (!TIME_UNITS.includes(context.xUnit)) {
    return `lines are drawn on a time axis, and x is ${context.xUnit}`;
  }
  if (context.yUnit !== 'meters') {
    return `lines are drawn in metres, and y is ${context.yUnit}`;
  }
  if (context.verticalRef && context.verticalRef !== spec.verticalRef) {
    const reference = REFERENCES[spec.verticalRef] ?? spec.verticalRef;
    return (
      `it is referenced to the ${reference} and the echogram is drawn in ` +
      context.verticalRef
    );
  }
  return undefined;
}

/** The lines that draw: visible and without a problem. */
export function drawnLines(specs: LineSpec[], context: LineContext): LineSpec[] {
  return specs.filter((spec) => spec.visible && !problemOf(spec, context));
}

/** Data space points, x in seconds from the epoch and y in metres, NaN kept. */
export function packLine(spec: LineSpec, epochNs: number): Float32Array<ArrayBuffer> {
  const points = new Float32Array(spec.pingTime.length * 2);
  for (let i = 0; i < spec.pingTime.length; i += 1) {
    points[2 * i] = (spec.pingTime[i] - epochNs) / 1e9;
    points[2 * i + 1] = spec.value[i];
  }
  return points;
}

/** How many segments of packed points draw, a NaN at either end stopping one. */
export function segmentsOf(points: Float32Array): number {
  let count = 0;
  for (let i = 0; i + 3 < points.length; i += 2) {
    if (Number.isFinite(points[i + 1]) && Number.isFinite(points[i + 3])) count += 1;
  }
  return count;
}

/**
 * Each line's nearest point within one median spacing of a time.
 *
 * Lines sharing a label, the pieces of one line over a mapped step, read as
 * one: the first with a value at the time, else the first found.
 *
 * Args:
 *   specs: The lines drawn.
 *   timeNs: The time under the cursor, nanoseconds since 1970.
 *   spacings: Each line's median spacing by id, worked out when it was set;
 *     a line missing from it is measured here.
 */
export function probeLines(
  specs: LineSpec[],
  timeNs: number,
  spacings?: Map<string, number>,
): ProbeLine[] {
  const byLabel = new Map<string, ProbeLine>();
  for (const spec of specs) {
    const index = nearest(spec.pingTime, timeNs);
    if (index === undefined) continue;
    const spacing = spacings?.get(spec.id) ?? medianSpacing(spec.pingTime);
    if (Math.abs(spec.pingTime[index] - timeNs) > spacing) continue;
    const label = spec.label ?? spec.id;
    const value = spec.value[index];
    const found: ProbeLine = {
      id: spec.id,
      label,
      value: Number.isFinite(value) ? value : null,
      verticalRef: spec.verticalRef,
    };
    const held = byLabel.get(label);
    if (!held || (held.value === null && found.value !== null)) byLabel.set(label, found);
  }
  return [...byLabel.values()];
}

/** Index of the time nearest a time in rising times, or undefined for none. */
function nearest(times: Float64Array, time: number): number | undefined {
  if (!times.length) return undefined;
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] < time) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && time - times[low - 1] <= times[low] - time) return low - 1;
  return low;
}
