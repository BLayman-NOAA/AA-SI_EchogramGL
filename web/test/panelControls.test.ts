import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EchogramViewOptions, Probe } from '../src/app/EchogramView';
import { EchogramPanel } from '../src/panel/EchogramPanel';
import { createLayerControls } from '../src/panel/controls/layers';

/**
 * Enough of the DOM for the panel to build its controls: the node test
 * environment has none, and the panel only appends, labels and listens.
 */
class FakeElement {
  children: (FakeElement | string)[] = [];
  parent?: FakeElement;
  className = '';
  id = '';
  title = '';
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  /** Set where a test cares which window the element is shown in. */
  ownerDocument?: { defaultView: unknown };
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = {
    add: (name: string) => {
      this.className = `${this.className} ${name}`.trim();
    },
  };
  private listeners = new Map<string, (() => void)[]>();

  constructor(readonly tagName: string) {}

  get options(): FakeElement[] {
    return this.children.filter(
      (child): child is FakeElement => typeof child !== 'string' && child.tagName === 'option',
    );
  }

  get textContent(): string {
    return this.children
      .map((child) => (typeof child === 'string' ? child : child.textContent))
      .join('');
  }

  set textContent(text: string) {
    this.children = text ? [text] : [];
  }

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node !== 'string') node.parent = this;
      this.children.push(node);
    }
  }

  appendChild(node: FakeElement) {
    this.append(node);
  }

  prepend(...nodes: (FakeElement | string)[]) {
    this.children.unshift(...nodes);
  }

  insertBefore(node: FakeElement, before: FakeElement) {
    const at = this.children.indexOf(before);
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
  }

  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener() {}

  dispatch(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

function fakeDocument() {
  return {
    head: new FakeElement('head'),
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
  };
}

/** Every element under a root, depth first. */
function all(root: FakeElement): FakeElement[] {
  return root.children.flatMap((child) =>
    typeof child === 'string' ? [] : [child, ...all(child)],
  );
}

/** The control labelled with a caption. */
function control(root: FakeElement, caption: string): FakeElement {
  const label = all(root).find((element) => element.tagName === 'label' && element.children[0] === caption);
  return label!.children[1] as FakeElement;
}

const views: FakeView[] = [];

/** A view holding a source it cannot describe, as one with nothing open in view once could. */
class FakeView {
  readonly canvas = new FakeElement('canvas');
  readonly sourceIds = ['steps'];
  readonly layers = [{ id: 'steps-layer', source: 'steps', channel: 0 }];
  readonly warnings = ['3 files of steps failed to open.'];
  readonly info = undefined;
  readonly setOptions = vi.fn(async () => undefined);
  readonly setLines = vi.fn();

  constructor(readonly options: EchogramViewOptions) {
    views.push(this);
  }
}

// Resolved when the panel builds its view, by which time FakeView exists.
vi.mock('../src/app/EchogramView', () => ({
  EchogramView: function EchogramView(options: EchogramViewOptions) {
    return new FakeView(options);
  },
}));

describe('a panel whose view cannot describe itself', () => {
  let container: FakeElement;

  beforeEach(() => {
    views.length = 0;
    vi.stubGlobal('window', { document: fakeDocument() });
    vi.stubGlobal('Option', function Option(label: string, value: string) {
      const option = new FakeElement('option');
      option.textContent = label;
      option.value = value;
      return option;
    });
    container = new FakeElement('div');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function open() {
    const panel = new EchogramPanel({
      container: container as unknown as HTMLElement,
      context: undefined as never,
    });
    return { panel, view: views[0] };
  }

  it('still hands a changed control to the view', () => {
    const { view } = open();
    const colormap = control(container, 'colormap');
    colormap.value = 'inferno';
    colormap.dispatch('change');
    expect(view.setOptions).toHaveBeenCalledTimes(1);
    expect(view.setOptions.mock.calls[0]).toMatchObject([{ colormap: 'inferno' }]);
  });

  it('still says what the view wants said', () => {
    const { view } = open();
    view.options.onViewChange!();
    const readout = all(container).find((element) => element.className === 'egl-readout')!;
    expect(readout.textContent).toContain('failed to open');
  });

  it('leaves a held readout alone', () => {
    const { view } = open();
    const probe: Probe = {
      x: 10,
      y: 20,
      xUnit: 'seconds',
      yUnit: 'meters',
      verticalRef: 'depth',
      layers: [],
      lines: [],
    };
    view.options.onHover!(probe);
    view.options.onViewChange!();
    const readout = all(container).find((element) => element.className === 'egl-readout')!;
    expect(readout.textContent).not.toContain('failed to open');
    expect(readout.textContent).toContain('20.0 m');
  });

  it('hands lines to the view and reads them under the pointer', () => {
    const { panel, view } = open();
    const line = {
      id: 'fit#a',
      label: 'dive_fit',
      pingTime: Float64Array.from([0, 1]),
      value: Float64Array.from([10, 11]),
      verticalRef: 'depth' as const,
      color: '#e040fb',
      width: 2,
      opacity: 1,
      visible: true,
    };
    panel.setLines([line]);
    expect(view.setLines).toHaveBeenCalledWith([line]);
    view.options.onHover!({
      x: 10,
      y: 20,
      xUnit: 'seconds',
      yUnit: 'meters',
      verticalRef: 'depth',
      layers: [],
      lines: [{ id: 'fit#a', label: 'dive_fit', value: 10.04, verticalRef: 'depth' }],
    });
    const readout = all(container).find((element) => element.className === 'egl-readout')!;
    expect(readout.textContent).toContain('dive_fit  10.0 m');
  });
});

describe('the layer rows', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { document: fakeDocument() });
    vi.stubGlobal('Option', function Option(label: string, value: string) {
      const option = new FakeElement('option');
      option.textContent = label;
      option.value = value;
      return option;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Each row's channel and its up button, top row first. */
  function rows(list: FakeElement) {
    return (list.children as FakeElement[]).map((row) => {
      const [, , channel] = row.children as FakeElement[];
      const buttons = row.children[row.children.length - 1] as FakeElement;
      return { channel: channel.value, up: buttons.children[0] as FakeElement };
    });
  }

  it('list the layer drawn on top first, as the bottom row draws first', () => {
    const list = new FakeElement('div');
    const controls = createLayerControls(
      list as unknown as HTMLElement,
      new FakeElement('button') as unknown as HTMLButtonElement,
      () => undefined,
    );
    controls.set([
      { id: 'under', channel: 0 },
      { id: 'over', channel: 1 },
    ]);
    expect(rows(list).map((row) => row.channel)).toEqual(['1', '0']);

    rows(list)[1].up.dispatch('click');
    expect(controls.read().map((layer) => layer.id)).toEqual(['over', 'under']);
    expect(rows(list).map((row) => row.channel)).toEqual(['0', '1']);
  });

  it('hand an edit over on a frame of the window showing them', () => {
    // The rows are in a window the host opened. The window the script is in
    // gets no frames while that one covers it, so its callbacks never run.
    const frames: (() => void)[] = [];
    const own = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', own);
    const list = new FakeElement('div');
    list.ownerDocument = {
      defaultView: { requestAnimationFrame: (run: () => void) => frames.push(run) },
    };
    const changed = vi.fn();
    const controls = createLayerControls(
      list as unknown as HTMLElement,
      new FakeElement('button') as unknown as HTMLButtonElement,
      changed,
    );
    controls.set([{ id: 'only', channel: 0 }]);

    const [visible] = (list.children[0] as FakeElement).children as FakeElement[];
    visible.checked = false;
    visible.dispatch('change');
    expect(own).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();

    frames.shift()!();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(controls.read()[0].visible).toBe(false);
  });
});
