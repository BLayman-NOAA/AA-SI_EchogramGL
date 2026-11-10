/**
 * Frames, and the window they come from.
 *
 * A dragged slider and a held spinner arrow both fire far faster than a frame.
 * Acting on every event queues work the next event has already made stale, and
 * on a control that reopens a store that is what makes a drag stutter instead
 * of following the pointer.
 *
 * The frames are those of the window the element is shown in, which is not
 * the script's own once a host puts the element in a window it opened. A
 * browser gives a hidden or covered window no frames, so work waiting on the
 * script's window would stop whenever the window showing the echogram covered
 * it.
 */

/** The window an element is shown in. */
export function windowOf(element: Element): Window & typeof globalThis {
  return element.ownerDocument.defaultView ?? window;
}

/**
 * Run at most once per frame of the window showing an element.
 *
 * Each scheduler holds its own pending frame, so two controls dragged at once
 * do not swallow each other.
 */
export function perFrame(run: () => void, element: Element): () => void {
  let pending = 0;
  return () => {
    if (pending) return;
    pending = windowOf(element).requestAnimationFrame(() => {
      pending = 0;
      run();
    });
  };
}
