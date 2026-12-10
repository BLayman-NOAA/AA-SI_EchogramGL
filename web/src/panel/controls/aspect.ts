/**
 * Aspect policy control.
 *
 * The exaggeration slider is logarithmic. A useful setting runs from squashing
 * a long transit into the panel to stretching a thin layer open, and a linear
 * slider would spend nearly all its travel above ten.
 */

import type { ViewInfo } from '../../app/EchogramView';
import { perFrame } from '../../app/schedule';
import type { AspectMode } from '../../app/viewport';

/**
 * The ends of the travel, before a long survey raises the top (see
 * maxExaggeration). Roughly symmetric about one, so true scale sits near the
 * middle rather than off to one side, and deliberately narrower than the range
 * the viewport will accept: the slider is for finding a shape by eye, and
 * decades nobody uses only cost precision in the ones they do. A factor outside
 * the travel still displays, clamped to the nearest end.
 */
export const MIN_EXAGGERATION = 0.01;
export const MAX_EXAGGERATION = 250;

/** Travel kept above the factor that fits the whole data. */
const FIT_HEADROOM = 2;

/** Slider positions, fine enough that a drag reads as continuous. */
const STEPS = 1000;

export interface AspectSelection {
  mode: AspectMode;
  /**
   * Present only when the slider was moved or a preset set it.
   *
   * Absent under a free policy, where there is no factor to hold, and absent on
   * a change that was not about the aspect at all. The slider is a readout as
   * well as an entry, and returning its position every time would push a value
   * rounded to the nearest step back at the view, reshaping the picture on a
   * colormap change and undoing a fit that had just been made.
   */
  exaggeration?: number;
}

export interface AspectControls {
  update(info: ViewInfo): void;
  /** Take the selection, and the factor only if the user changed it. */
  read(): AspectSelection;
  /** Set the slider from a value, for the true scale and fit buttons. */
  set(mode: AspectMode, exaggeration: number): void;
}

export interface AspectElements {
  mode: HTMLSelectElement;
  slider: HTMLInputElement;
  readout: HTMLElement;
  trueScale: HTMLButtonElement;
}

export function createAspectControls(
  elements: AspectElements,
  onChange: () => void,
): AspectControls {
  elements.slider.min = '0';
  elements.slider.max = String(STEPS);
  elements.slider.step = '1';

  // Whether the factor on the slider is the user's, or just the shape the view
  // reported back the last time it was asked.
  let touched = false;
  // The factor at the top of the travel, which follows the data and the panel.
  let max = MAX_EXAGGERATION;
  // A drag fires input far faster than a frame. Redrawing per event would
  // queue work the next event has already made stale.
  const smooth = perFrame(onChange, elements.slider);

  elements.mode.addEventListener('change', onChange);
  elements.slider.addEventListener('input', () => {
    touched = true;
    elements.readout.textContent = format(toExaggeration(elements.slider, max));
    smooth();
  });

  return {
    update(info: ViewInfo) {
      elements.mode.value = info.aspect;
      const top = maxExaggeration(info);
      // A position only means a factor against its top end, so a new top moves
      // even a slider in use. The tolerance is for rounding: a pan or a zoom
      // recomputes the same top.
      const rescaled = Math.abs(top / max - 1) > 1e-6;
      if (rescaled) max = top;
      if (rescaled || elements.slider.ownerDocument.activeElement !== elements.slider) {
        elements.slider.value = String(toPosition(info.exaggeration, max));
      }
      elements.readout.textContent = format(info.exaggeration);
      // Free means the two axes move independently, so there is no factor to
      // hold. The slider still reports the shape the view happens to have,
      // which is what a lock would start from.
      const locked = info.aspect === 'locked';
      elements.slider.disabled = !locked;
      elements.slider.title = locked
        ? 'how many times larger a depth unit draws than a horizontal one'
        : 'the shape this view happens to have; lock the aspect to set it';
      // FR-72: no physical ratio between the axes exists on a time or ping
      // axis, so true scale is not offered there.
      elements.trueScale.disabled = !info.trueScaleAvailable;
      elements.trueScale.title = info.trueScaleAvailable
        ? 'a metre of depth drawn like a metre of track'
        : 'true scale needs a distance axis';
    },
    read() {
      const mode = elements.mode.value as AspectMode;
      const chosen = touched && mode === 'locked';
      touched = false;
      return {
        mode,
        exaggeration: chosen ? toExaggeration(elements.slider, max) : undefined,
      };
    },
    set(mode: AspectMode, exaggeration: number) {
      elements.mode.value = mode;
      elements.slider.value = String(toPosition(exaggeration, max));
      elements.readout.textContent = format(exaggeration);
      touched = true;
    },
  };
}

/**
 * The factor at the top of the slider for the data in view.
 *
 * A view opens at the factor that fits the data to the panel, and for a whole
 * cruise that runs to thousands. The top reaches past it, so the slider can
 * always return to the view it opened on.
 */
export function maxExaggeration(
  info: Pick<ViewInfo, 'x' | 'y' | 'exaggeration' | 'bounds'>,
): number {
  const across = span(info.bounds.x) / span(info.x);
  const down = span(info.bounds.y) / span(info.y);
  const top = ((info.exaggeration * across) / down) * FIT_HEADROOM;
  return Number.isFinite(top) ? Math.max(MAX_EXAGGERATION, top) : MAX_EXAGGERATION;
}

function span(range: readonly [number, number]): number {
  return Math.abs(range[1] - range[0]);
}

export function toExaggeration(slider: HTMLInputElement, max = MAX_EXAGGERATION): number {
  return exaggerationAt(Number(slider.value) / STEPS, max);
}

/** Position 0 to 1 along the slider to a factor. */
export function exaggerationAt(fraction: number, max = MAX_EXAGGERATION): number {
  const low = Math.log10(MIN_EXAGGERATION);
  const high = Math.log10(max);
  return 10 ** (low + fraction * (high - low));
}

/** A factor back to a slider position, clamped to the ends. */
export function toPosition(exaggeration: number, max = MAX_EXAGGERATION): number {
  const low = Math.log10(MIN_EXAGGERATION);
  const high = Math.log10(max);
  const fraction = (Math.log10(exaggeration) - low) / (high - low);
  return Math.round(Math.min(Math.max(fraction, 0), 1) * STEPS);
}

function format(value: number): string {
  if (value >= 100) return value.toFixed(0);
  if (value >= 1) return value.toFixed(2);
  return value.toPrecision(2);
}
