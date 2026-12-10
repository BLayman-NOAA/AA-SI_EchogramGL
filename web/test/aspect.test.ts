import { describe, expect, it } from 'vitest';

import type { ViewInfo } from '../src/app/EchogramView';
import { Viewport, fitAll, type Range } from '../src/app/viewport';
import {
  MAX_EXAGGERATION,
  MIN_EXAGGERATION,
  type AspectElements,
  createAspectControls,
  exaggerationAt,
  maxExaggeration,
  toPosition,
} from '../src/panel/controls/aspect';

describe('exaggeration slider', () => {
  it('spans the ends of its range', () => {
    expect(exaggerationAt(0)).toBeCloseTo(MIN_EXAGGERATION, 9);
    expect(exaggerationAt(1)).toBeCloseTo(MAX_EXAGGERATION, 9);
  });

  it('puts true scale near the middle of the travel', () => {
    // Not exactly at the middle: the range reaches further above one than
    // below, because stretching a thin layer open is asked for more often than
    // squashing one flat. A linear slider over the same range would spend a
    // ten thousandth of its travel below one, which is half the useful
    // settings.
    expect(toPosition(1) / 1000).toBeGreaterThan(0.4);
    expect(toPosition(1) / 1000).toBeLessThan(0.6);
  });

  it('round trips a factor through a slider position', () => {
    // One step is under half a percent of a decade, so the round trip is close
    // in proportion rather than in absolute terms.
    for (const value of [0.05, 1, 7.5, 200]) {
      const back = exaggerationAt(toPosition(value) / 1000);
      expect(Math.abs(back / value - 1)).toBeLessThan(0.01);
    }
  });

  it('clamps a factor outside the range to an end', () => {
    expect(toPosition(1e6)).toBe(1000);
    expect(toPosition(1e-6)).toBe(0);
  });
});

describe('exaggeration slider on a long survey', () => {
  // HB2407: 2.3 million pings over 510 m, which fits a panel like this at 4164.
  const bounds = { x: [0, 2_319_720] as Range, y: [0, 510] as Range };
  const panel = { width: 1000, height: 915.5 };

  function infoOf(view: Viewport, extent = bounds): ViewInfo {
    return {
      aspect: view.mode,
      exaggeration: view.exaggeration,
      x: view.x,
      y: view.y,
      bounds: extent,
      trueScaleAvailable: false,
    } as ViewInfo;
  }

  function locked(extent = bounds): Viewport {
    const view = fitAll(extent.x, extent.y, panel);
    view.setMode('locked', view.exaggeration);
    return view;
  }

  function controls() {
    const ownerDocument = {
      activeElement: undefined as unknown,
      defaultView: { requestAnimationFrame: () => 1 },
    };
    let input = () => {};
    const slider = {
      value: '0',
      ownerDocument,
      addEventListener: (_type: string, run: () => void) => (input = run),
    };
    const readout = { textContent: '' };
    const elements = {
      mode: { value: 'locked', addEventListener() {} },
      slider,
      readout,
      trueScale: {},
    } as unknown as AspectElements;
    return {
      slider,
      readout,
      input: () => input(),
      focus: () => (ownerDocument.activeElement = slider),
      aspect: createAspectControls(elements, () => {}),
    };
  }

  it('reaches twice the factor that fits the survey', () => {
    const view = locked();
    expect(view.exaggeration).toBeCloseTo(4164, 0);
    expect(maxExaggeration(infoOf(view))).toBeCloseTo(view.exaggeration * 2, 6);
  });

  it('keeps the usual top where the data fits below it', () => {
    const small = { x: [0, 3000] as Range, y: [0, 500] as Range };
    expect(maxExaggeration(infoOf(locked(small), small))).toBe(MAX_EXAGGERATION);
  });

  it('keeps its top while the view pans, zooms and changes shape', () => {
    const view = locked();
    const top = maxExaggeration(infoOf(view));
    view.zoomAt(0.01, 0.3, 0.2);
    view.panBy(200, 10);
    expect(maxExaggeration(infoOf(view)) / top).toBeCloseTo(1, 9);
    view.setExaggeration(12);
    expect(maxExaggeration(infoOf(view)) / top).toBeCloseTo(1, 9);
  });

  it('falls back to the usual top when an extent is empty', () => {
    const empty = { ...infoOf(locked()), y: [5, 5] as Range, bounds: { x: bounds.x, y: [5, 5] as Range } };
    expect(maxExaggeration(empty)).toBe(MAX_EXAGGERATION);
  });

  it('can be dragged away from the opening view and back', () => {
    const { slider, readout, input, focus, aspect } = controls();
    const view = locked();
    const fitted = view.exaggeration;
    aspect.update(infoOf(view));
    const opening = slider.value;
    expect(Number(opening)).toBeLessThan(1000);

    const drag = (value: string) => {
      focus();
      slider.value = value;
      input();
      view.setExaggeration(aspect.read().exaggeration!);
      aspect.update(infoOf(view));
    };
    drag('400');
    expect(view.exaggeration).toBeLessThan(50);
    drag(opening);
    expect(Math.abs(view.exaggeration / fitted - 1)).toBeLessThan(0.01);
    expect(Number(readout.textContent) / fitted).toBeCloseTo(1, 1);
  });

  it('moves a focused slider when a resize changes its top', () => {
    const { slider, focus, aspect } = controls();
    const view = locked();
    aspect.update(infoOf(view));
    focus();
    const before = slider.value;
    view.setPanel({ width: 250, height: panel.height });
    aspect.update(infoOf(view));
    expect(slider.value).not.toBe(before);
    expect(Number(slider.value)).toBe(
      toPosition(view.exaggeration, maxExaggeration(infoOf(view))),
    );
  });
});
