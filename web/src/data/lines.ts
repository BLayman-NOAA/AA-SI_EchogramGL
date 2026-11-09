/**
 * Lines read from the catalog server.
 *
 * A line is a depth along ping_time alone, such as a dive's fitted depth,
 * stored beside the value it is drawn over. `/api/line/<mount>/<var>` answers
 * with its times and values; a gap in the line is null.
 */

import { StoreError } from './contract';
import { fetchJson } from './pieces';

/** What `/api/line/<mount>/<var>` answers. */
export interface LinePayload {
  name: string;
  longName: string | null;
  units: string | null;
  verticalReference: 'depth' | 'range';
  /** Nanoseconds since 1970. */
  pingTime: number[];
  value: (number | null)[];
}

/** One line, ready to draw. */
export interface LineData {
  name: string;
  longName: string | null;
  units: string | null;
  verticalRef: 'depth' | 'range';
  /** Nanoseconds since 1970. */
  pingTime: Float64Array;
  /** Metres, NaN where the line has no value. */
  value: Float64Array;
}

/** Fetch one line, or say what the server reported. */
export async function fetchLine(url: string, signal?: AbortSignal): Promise<LineData> {
  return lineData(await fetchJson<LinePayload>(url, signal));
}

/** A line payload as typed arrays, null read as NaN. */
export function lineData(payload: LinePayload): LineData {
  const { pingTime, value } = payload;
  if (pingTime.length !== value.length) {
    throw new StoreError(
      `line ${payload.name} has ${pingTime.length} times and ${value.length} values`,
    );
  }
  return {
    name: payload.name,
    longName: payload.longName,
    units: payload.units,
    verticalRef: payload.verticalReference,
    pingTime: Float64Array.from(pingTime),
    value: Float64Array.from(value, (v) => v ?? NaN),
  };
}
