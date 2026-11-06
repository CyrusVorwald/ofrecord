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
 * - A navigation asked for while a Back is being heard, that waits for a step back (a menu's held
 *   item, pressed again as the menu's entry is popped, that closes a layer beneath and goes
 *   elsewhere), keeps the router from hearing that Back: the navigation is the router's, which
 *   already shows where it is going, so following the Back would take it back to the page it is
 *   leaving. The router's push and the layer's step are made in microtasks after the layers have
 *   heard the Back, and a browser runs those between one listener of an event it dispatches and
 *   the next (not of one a script dispatches), so a second capturing listener, added just after
 *   the first, sees them before the router does.
 * - An entry whose layer closed while another sat above it is stepped over when it is reached, and
 *   a navigation from the top of a stack of layers closes every layer under it too, their entries
 *   stepped over, so Back from where it went returns to the page in one press.
 * - An entry marked by no open layer, one left by a reload or by Back and then reached by Forward,
 *   is passed in the way the person was going, so one Back or one Forward is one move between
 *   pages. Two such entries become the page's own instead: the one a tab reloaded with a layer
 *   open starts on, whose mark comes off as the tab loads, and the tab's last entry, reached by
 *   Forward with nothing further, whose mark comes off when it is reached.
 *
 * The browser's own `pushState` and `replaceState` are wrapped once, before the router wraps them
 * (`installLayerHistory`, called as the web app's router is made, and on first use otherwise), and
 * this module's `popstate` listener is a capturing one added first, so it reads and fixes the entry
 * a Back lands on before the router does.
 */

/** The mark on an entry a layer pushed; its value is the layer's id. */
const LAYER_MARK = "ofrecordLayer";
/** How many layers' entries an entry sits above its page's: 1 for the first layer's, and on. */
const DEPTH = "ofrecordDepth";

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
/** The Back being heard now, while its listeners run, and the one a navigation was asked during. */
let hearing: Event | null = null;
let navigatedDuring: Event | null = null;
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

const depthOf = (state: unknown): number =>
  state && typeof state === "object"
    ? (((state as Record<string, unknown>)[DEPTH] as number | undefined) ?? 0)
    : 0;

/**
 * Where an entry sits in the tab, to tell a Back from a Forward: the router's index of its page
 * (`__TSR_index`, which a layer's entry shares with its page), then its layer's depth above it.
 */
const positionOf = (state: unknown): [number, number] => [
  state && typeof state === "object"
    ? (((state as Record<string, unknown>).__TSR_index as number | undefined) ?? 0)
    : 0,
  depthOf(state),
];
/** The current entry's position, as last read: where a Back or a Forward came from. */
let lastPosition: [number, number] = [0, 0];
const noteWhere = () => {
  lastPosition = positionOf(window.history.state);
};

const unmarked = (state: unknown) => {
  if (!state || typeof state !== "object") return state;
  const { [LAYER_MARK]: _, ...rest } = state as Record<string, unknown>;
  return rest;
};

/** Steps back `by` entries in one move, counted until it lands. */
const stepBack = (by = 1) => {
  stepping += 1;
  clearTimeout(stepTimer);
  // A step that lands nowhere (the tab's first entry) must not hold what waits forever.
  stepTimer = setTimeout(() => {
    if (stepping === 0) return;
    stepping = 0;
    settle();
  }, STEP_LIMIT_MS);
  if (by === 1) window.history.back();
  else window.history.go(-by);
};

/**
 * Steps forward past an entry no open layer holds, as a Forward reached it; where there is nothing
 * further (the last entry), its mark comes off instead, so it is the page's again: the one Back
 * that then returns to the same page is all that remains, and only after a Forward.
 */
const stepForward = (mark: string) => {
  window.history.forward();
  setTimeout(() => {
    if (markOf(window.history.state) === mark) {
      nativeReplace(unmarked(window.history.state), "");
      noteWhere();
    }
  }, 300);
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

/** Whether the entry `state` lies past where the tab was: a Forward, not a Back. */
const wentForward = (state: unknown) => {
  const [index, depth] = positionOf(state);
  const [was, wasDepth] = lastPosition;
  lastPosition = [index, depth];
  return index > was || (index === was && depth > wasDepth);
};

/** Writes the address a replace made while a layer was open onto the entry a Back reached. */
const carryBase = (state: unknown, mark: string | undefined) => {
  if (base === null) return;
  const at = base;
  if (!mark) base = null;
  if (window.location.href !== new URL(at, window.location.href).href) nativeReplace(state, "", at);
};

const onPop = (event: PopStateEvent) => {
  // Only a Back that goes on to the router is watched for a navigation (`afterPop`).
  hearing = null;
  if (stepping > 0) stepping -= 1;
  const mark = markOf(event.state);
  const forward = wentForward(event.state);
  if (mark && (closed.has(mark) || !open.includes(mark))) {
    // An entry no open layer holds: one closed beneath another, one left by a reload or by Back
    // and then reached by Forward. It is passed in the way the person was going, and nothing
    // reads it, so one Back or one Forward is one move between pages.
    closed.delete(mark);
    event.stopImmediatePropagation();
    if (forward) stepForward(mark);
    else stepBack();
    return;
  }
  carryBase(event.state, mark);
  if (stepping === 0 && settle()) {
    // The navigation that waited is the router's, which already shows where it went: the step
    // back it waited for is not a Back the router should follow.
    event.stopImmediatePropagation();
  } else hearing = event;
  for (const listener of [...listeners]) listener("pop");
};

/**
 * After the layers have heard a Back, and the microtasks their listeners started have run: a
 * navigation asked for meanwhile is the router's, waiting for a step back, so the router does not
 * follow this Back to the page it is leaving.
 */
const afterPop = (event: PopStateEvent) => {
  if (hearing === event) hearing = null;
  if (navigatedDuring !== event) return;
  navigatedDuring = null;
  event.stopImmediatePropagation();
};

/**
 * A navigation from inside layers: each open layer closes; their entries are gone, the top one's
 * taken by the navigation and those beneath it stepped back over before it is pushed.
 */
const navigatedFromLayers = () => {
  open = [];
  closed.clear();
  for (const listener of [...listeners]) listener("navigate");
};

/**
 * A navigation under a step back still on its way, or from a stack of layers: once the steps land
 * on the page's own entry it is pushed from there, so no layer's entry is left in the tab to cost
 * a Back or a Forward (review I2).
 */
const navigateOnceStepped = (depth: number, ...args: Parameters<Push>) => {
  if (depth > 1 && stepping === 0) stepBack(depth);
  const go = () => {
    (currentLayer() ? nativeReplace : nativePush)(...args);
    noteWhere();
  };
  waiting.push({ run: go, navigation: true });
  if (hearing) navigatedDuring = hearing;
  if (open.length) navigatedFromLayers();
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
  // A tab reloaded with a layer open starts on its entry, which no layer holds now; those of the
  // layers under it are passed by the first Back (`onPop`).
  if (markOf(history.state)) nativeReplace(unmarked(history.state), "");
  noteWhere();
  history.pushState = (data, unused, url) => {
    if (markOf(data)) {
      push.call(history, data, unused, url);
      noteWhere();
      return;
    }
    base = null;
    const depth = depthOf(history.state);
    if (stepping > 0 || depth > 1) {
      navigateOnceStepped(depth, data, unused, url);
      return;
    }
    if (currentLayer()) {
      replace.call(history, data, unused, url);
      noteWhere();
      navigatedFromLayers();
      return;
    }
    push.call(history, data, unused, url);
    noteWhere();
  };
  history.replaceState = (data, unused, url) => {
    const mark = currentLayer();
    if (!mark || markOf(data)) return replace.call(history, data, unused, url);
    // The page's own entry gets the address once the layer's entry is popped.
    base = url == null ? window.location.href : String(url);
    const depth = depthOf(history.state);
    return replace.call(
      history,
      { ...(data as object), [LAYER_MARK]: mark, [DEPTH]: depth },
      unused,
      url,
    );
  };
  window.addEventListener("popstate", onPop, { capture: true });
  window.addEventListener("popstate", afterPop, { capture: true });
}

/** Whether the module is installed over the browser's own history, before any router's. */
export const installedFirst = () => installed && wrapsNative;

/** Pushes layer `id`'s entry on the same address, now or once a step back has landed. */
export function enterLayer(id: string) {
  installLayerHistory();
  closed.delete(id);
  open = [...open.filter((o) => o !== id), id];
  const push = () => {
    const state = window.history.state;
    window.history.pushState({ ...state, [LAYER_MARK]: id, [DEPTH]: depthOf(state) + 1 }, "");
  };
  if (stepping > 0) waiting.push({ run: push, layer: id });
  else push();
}

/**
 * Takes layer `id`'s entry back off as it closes by anything but Back: a step back while its entry
 * is current; its push dropped if it is still waiting; stepped over later if a layer above it is
 * still open; nothing once a navigation took its place.
 */
export function leaveLayer(id: string) {
  const was = open.includes(id);
  open = open.filter((o) => o !== id);
  const queued = waiting.findIndex((item) => item.layer === id);
  if (queued >= 0) {
    waiting.splice(queued, 1);
    return;
  }
  // Closed already by a navigation, which took its entry with it: nothing to step.
  if (!was) return;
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
  hearing = null;
  navigatedDuring = null;
  base = null;
  closed.clear();
  open = [];
  listeners.clear();
  if (window.history.state && markOf(window.history.state))
    nativeReplace(unmarked(window.history.state), "");
}
