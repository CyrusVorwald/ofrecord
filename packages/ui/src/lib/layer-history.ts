/**
 * The tab's history as layers use it (interaction standard CT-4, CT-7): a layer that opens pushes
 * an entry on the same address, marked with its id, so Back closes it; closing it any other way
 * steps that entry back off. One module owns every layer's entries, so a layer never has to know
 * what the page does around it:
 *
 * - A navigation pushed while a layer's entry is current takes that entry's place, so Back from
 *   where it went returns to the page as it was, not to the closed layer (review I2, R2-B2).
 * - A navigation, or another layer's entry, asked for while a step back is on its way waits for it
 *   to land, so nothing is closed and navigated away from, or followed by another layer, in one
 *   tick (records-lists R2-N4), and no caller waits for it by hand.
 * - An address a replace writes while a layer is open (a filter chosen in its popover) is written
 *   onto the page's entry beneath too, so Back closes the layer and keeps the change.
 * - An entry whose layer closed while another sat above it is stepped over when it is reached.
 *
 * The browser's own `pushState` and `replaceState` are wrapped once, before the router wraps them
 * (`installLayerHistory`, called as the web app's router is made, and on first use otherwise), and
 * this module's `popstate` listener is a capturing one added first, so it reads and fixes the entry
 * a Back lands on before the router does.
 */

/** The mark on an entry a layer pushed; its value is the layer's id. */
const LAYER_MARK = "ofrecordLayer";

type Push = (data: unknown, unused: string, url?: string | URL | null) => void;

/** How long a step back may take to land before it is taken as one that went nowhere. */
const STEP_LIMIT_MS = 1000;

let installed = false;
let nativePush: Push = () => {};
let nativeReplace: Push = () => {};
/** Steps back this module asked for that have not landed. */
let stepping = 0;
let stepTimer: ReturnType<typeof setTimeout> | undefined;
/** What waits for the steps back to land, in the order it was asked for. */
let waiting: { run: () => void; layer?: string; navigation?: boolean }[] = [];
/** The address a replace wrote while a layer was open, for the entries beneath it. */
let base: string | null = null;
/** Layers that closed while their entry was not current, stepped over when one is reached. */
const closed = new Set<string>();
const listeners = new Set<() => void>();

const markOf = (state: unknown): string | undefined =>
  state && typeof state === "object"
    ? ((state as Record<string, unknown>)[LAYER_MARK] as string | undefined)
    : undefined;

/** The id of the layer whose entry is current, if one's is. */
export const currentLayer = () =>
  typeof window === "undefined" ? undefined : markOf(window.history.state);

const unmarked = (state: unknown) => {
  if (!state || typeof state !== "object") return state;
  const { [LAYER_MARK]: _, ...rest } = state as Record<string, unknown>;
  return rest;
};

const stepBack = () => {
  stepping += 1;
  clearTimeout(stepTimer);
  // A step that lands nowhere (the tab's first entry) must not hold what waits forever.
  stepTimer = setTimeout(() => {
    if (stepping === 0) return;
    stepping = 0;
    settle();
  }, STEP_LIMIT_MS);
  window.history.back();
};

/** Runs what waited for the steps back; whether a navigation was among it. */
const settle = () => {
  const ready = waiting;
  waiting = [];
  let navigated = false;
  for (const item of ready) {
    item.run();
    if (item.navigation) navigated = true;
  }
  return navigated;
};

const onPop = (event: PopStateEvent) => {
  if (stepping > 0) stepping -= 1;
  const mark = markOf(event.state);
  if (mark && closed.has(mark)) {
    // A layer that closed beneath another: step over its entry, and let nothing read it.
    closed.delete(mark);
    event.stopImmediatePropagation();
    stepBack();
    return;
  }
  if (base !== null) {
    const at = base;
    if (!mark) base = null;
    if (window.location.href !== new URL(at, window.location.href).href)
      nativeReplace(event.state, "", at);
  }
  if (stepping === 0 && settle()) {
    // The navigation that waited is the router's, which already shows where it went: the step
    // back it waited for is not a Back the router should follow.
    event.stopImmediatePropagation();
  }
  for (const listener of [...listeners]) listener();
};

/**
 * Wraps the tab's history once: a push with no layer's mark (a navigation) takes the place of the
 * current layer's entry, or waits for a step back to land; a replace while a layer's entry is
 * current keeps the mark and is remembered for the page's entry beneath.
 */
export function installLayerHistory() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const history = window.history;
  const push = history.pushState;
  const replace = history.replaceState;
  nativePush = History.prototype.pushState.bind(history);
  nativeReplace = History.prototype.replaceState.bind(history);
  history.pushState = (data, unused, url) => {
    if (markOf(data)) return push.call(history, data, unused, url);
    base = null;
    if (stepping > 0) {
      // Once landed, it takes the place of the entry it lands on if that is a layer's still open.
      const go = () => (currentLayer() ? nativeReplace : nativePush)(data, unused, url);
      waiting.push({ run: go, navigation: true });
      return;
    }
    if (currentLayer()) return replace.call(history, data, unused, url);
    return push.call(history, data, unused, url);
  };
  history.replaceState = (data, unused, url) => {
    const mark = currentLayer();
    if (!mark || markOf(data)) return replace.call(history, data, unused, url);
    // The page's own entry gets the address once the layer's entry is popped.
    base = url == null ? window.location.href : String(url);
    return replace.call(history, { ...(data as object), [LAYER_MARK]: mark }, unused, url);
  };
  window.addEventListener("popstate", onPop, { capture: true });
}

/** Pushes layer `id`'s entry on the same address, now or once a step back has landed. */
export function enterLayer(id: string) {
  installLayerHistory();
  closed.delete(id);
  const push = () => window.history.pushState({ ...window.history.state, [LAYER_MARK]: id }, "");
  if (stepping > 0) waiting.push({ run: push, layer: id });
  else push();
}

/**
 * Takes layer `id`'s entry back off as it closes by anything but Back: a step back while its entry
 * is current; its push dropped if it is still waiting; stepped over later if a layer above it is
 * still open; nothing once a navigation took its place.
 */
export function leaveLayer(id: string) {
  const queued = waiting.findIndex((item) => item.layer === id);
  if (queued >= 0) {
    waiting.splice(queued, 1);
    return;
  }
  if (currentLayer() === id) stepBack();
  else if (layerBeneath(id)) closed.add(id);
}

/** Whether layer `id`'s entry may still sit beneath the current one: another layer's is current. */
const layerBeneath = (id: string) => {
  const current = currentLayer();
  return current !== undefined && current !== id;
};

/** Hears every Back that lands, once this module has read it. */
export function onLayerPop(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Runs `run` once every step back asked for has landed, at once if none is on its way. */
export function afterLayerSteps(run: () => void) {
  if (stepping > 0) waiting.push({ run });
  else run();
}

/** Resets the module, for tests only. */
export function resetLayerHistoryForTest() {
  stepping = 0;
  waiting = [];
  base = null;
  closed.clear();
  listeners.clear();
  if (window.history.state && markOf(window.history.state))
    nativeReplace(unmarked(window.history.state), "");
}
