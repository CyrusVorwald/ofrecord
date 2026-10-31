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
 * - An entry whose layer closed while another sat above it is stepped over when it is reached, and
 *   a navigation from the top of a stack of layers closes every layer under it too, their entries
 *   stepped over, so Back from where it went returns to the page in one press.
 * - An entry marked by no open layer (a reload with a layer open, Forward onto a closed layer's
 *   entry) has its mark taken off when it is reached, so it is the page's again.
 *
 * The browser's own `pushState` and `replaceState` are wrapped once, before the router wraps them
 * (`installLayerHistory`, called as the web app's router is made, and on first use otherwise), and
 * this module's `popstate` listener is a capturing one added first, so it reads and fixes the entry
 * a Back lands on before the router does.
 */

/** The mark on an entry a layer pushed; its value is the layer's id. */
const LAYER_MARK = "ofrecordLayer";

type Push = (data: unknown, unused: string, url?: string | URL | null) => void;

/**
 * How long a step back may take to land before it is taken as one that went nowhere (the tab's
 * first entry), so what waits on it is not held forever. A step that lands later still, under a
 * frozen main thread, is read as the person's own Back: it closes the top layer, which is what that
 * Back would have done, so nothing is lost but the wait.
 */
const STEP_LIMIT_MS = 1000;

let installed = false;
let wrapsNative = false;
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
/** The layers open now, by their ids, the newest last. */
let open: string[] = [];
/** What each layer hears: a Back that landed, or a navigation that closed every open layer. */
type LayerEvent = "pop" | "navigate";
const listeners = new Set<(event: LayerEvent) => void>();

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
  if (mark && !open.includes(mark)) {
    // An entry no open layer holds (a reload, a Forward onto a closed layer's): the page's again.
    nativeReplace(unmarked(event.state), "");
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
  for (const listener of [...listeners]) listener("pop");
};

/**
 * A navigation from inside layers: each open layer closes, and the entries of those beneath the
 * top one, still in the tab's history, are stepped over when a Back reaches them.
 */
const navigatedFromLayers = () => {
  const were = open;
  open = [];
  for (const id of were) closed.add(id);
  for (const listener of [...listeners]) listener("navigate");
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
  // Before the router, whose history wraps these same methods: the router's wrapper then calls
  // this one, and this capturing popstate listener runs before the router's
  // (web/src/lib/layer-history-router.test.ts). `wrapsNative` says whether it came first.
  wrapsNative = history.pushState === History.prototype.pushState;
  const push = history.pushState;
  const replace = history.replaceState;
  nativePush = History.prototype.pushState.bind(history);
  nativeReplace = History.prototype.replaceState.bind(history);
  // A tab reloaded with a layer open starts on its entry, which no layer holds now.
  if (markOf(history.state)) nativeReplace(unmarked(history.state), "");
  history.pushState = (data, unused, url) => {
    if (markOf(data)) return push.call(history, data, unused, url);
    base = null;
    if (stepping > 0) {
      // Once landed, it takes the place of the entry it lands on if that is a layer's still open.
      const go = () => (currentLayer() ? nativeReplace : nativePush)(data, unused, url);
      waiting.push({ run: go, navigation: true });
      if (open.length) navigatedFromLayers();
      return;
    }
    if (currentLayer()) {
      replace.call(history, data, unused, url);
      navigatedFromLayers();
      return;
    }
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

/** Whether the module is installed over the browser's own history, before any router's. */
export const installedFirst = () => installed && wrapsNative;

/** Pushes layer `id`'s entry on the same address, now or once a step back has landed. */
export function enterLayer(id: string) {
  installLayerHistory();
  closed.delete(id);
  open = [...open.filter((o) => o !== id), id];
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
  open = open.filter((o) => o !== id);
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

/** Hears every Back that lands, once this module has read it, and a navigation from layers. */
export function onLayerPop(listener: (event: LayerEvent) => void) {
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

/**
 * Steps the tab back one entry that is the page's own, as a form whose open state is the address
 * closes (the case's `act`), counted as this module's own step so a navigation or a layer asked
 * for meanwhile waits for it; settles once it has landed and the frame after it has drawn.
 */
export function stepPageBack(): Promise<void> {
  installLayerHistory();
  return new Promise((resolve) => {
    stepBack();
    waiting.push({ run: () => requestAnimationFrame(() => resolve()) });
  });
}

/** Resets the module, for tests only. */
export function resetLayerHistoryForTest() {
  stepping = 0;
  waiting = [];
  base = null;
  closed.clear();
  open = [];
  listeners.clear();
  if (window.history.state && markOf(window.history.state))
    nativeReplace(unmarked(window.history.state), "");
}
