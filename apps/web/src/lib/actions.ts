import type { LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { apple } from "@/lib/platform";

// One model for what the reader can do, as Linear's contextual actions are: a screen registers its
// actions once, and the command palette, the keys, the row menus, and the shortcut help read them
// from here. A command is never sent from here but by take and release: an action that would
// decide puts focus on its control (product principle 4).

/**
 * Where an action applies: anywhere in the app, to the page shown, to the list's current row, to
 * the rows selected, or to the requirement open on the page.
 */
export type ActionScope = "global" | "page" | "row" | "selection" | "requirement";

/**
 * What an action does: goes somewhere, puts focus on a control, makes a soft write, or sends a
 * command (only take and release do, on one press).
 */
type ActionKind = "navigate" | "focus" | "soft" | "command";

/**
 * The key that does an action, `key` as `KeyboardEvent.key` names it, after the keys of `sequence`
 * pressed within `SEQUENCE_MS` of each other (G then W). A letter or a named key is held with Shift
 * only when `shift` says so, with Cmd on a Mac and Ctrl elsewhere only when `mod` does (Cmd with Z),
 * and with Control on a Mac only when `ctrl` does (⌃⇧F); a sign such as "?" is matched however the
 * layout types it.
 * `fromNoControl` keys (the arrows, Enter) act only where focus is on no control; a `local` key is
 * heard by its own element, so the page lists it and never presses it. `display` is the key as the
 * page shows it, `aria` as `aria-keyshortcuts` names it, which a sequence cannot be.
 */
export interface ActionKey {
  key: string;
  shift?: boolean;
  mod?: boolean;
  /** Held with Control on a Mac, which is not Cmd there, as Linear's ⌃⇧F; never off a Mac. */
  ctrl?: boolean;
  /** Held with Alt (Option), matched by the key's place, since macOS types a dead key under Option. */
  alt?: boolean;
  sequence?: string[];
  fromNoControl?: boolean;
  local?: boolean;
  display: string;
  aria?: string;
}

/**
 * One thing the reader can do. `group` is its heading in the palette, which lists only grouped
 * actions; `detail`, `marks`, `icon`, and `current` are how the palette shows it. `rank` decides
 * between actions that answer the same key, the highest first and the latest of equals; `element`
 * is its control, which must be shown for its key to act, and for a row's action, the row, which
 * must be the list's current row. A disabled action says why in `disabledReason`. `opens` keeps
 * focus in the form it opens as a menu closes; a `destructive` one comes last in a menu.
 */
export interface Action {
  id: string;
  label: string;
  group?: string | undefined;
  detail?: string | undefined;
  marks?: ReactNode;
  icon?: LucideIcon | undefined;
  current?: boolean | undefined;
  keywords?: string[] | undefined;
  /**
   * Found in the palette by the starts of its words alone, as a filter's value: "courier" never
   * finds "From: Jonah Whitlock of Quillon County Youth Works" (D-8).
   */
  strict?: boolean | undefined;
  key?: ActionKey | undefined;
  /** A key that does the same from the page, shown beside it in the palette; never pressed from here. */
  hint?: ActionKey | undefined;
  scope: ActionScope;
  rank?: number | undefined;
  element?: (() => HTMLElement | null) | undefined;
  enabled?: boolean | undefined;
  disabledReason?: string | undefined;
  destructive?: boolean | undefined;
  opens?: boolean | undefined;
  /**
   * What an action on the rows selected acts on, which the palette names in its chip ("4 cases"),
   * as Linear's names its targeted models.
   */
  target?: string | undefined;
  kind: ActionKind;
  run: () => unknown;
}

const NAMES: Record<string, string> = {
  ArrowDown: "↓",
  ArrowUp: "↑",
  Escape: "Esc",
};

/** Each key that may be held with another, in the order the page shows them, and how it is named. */
const HELD: [
  "ctrl" | "mod" | "alt" | "shift",
  { shown: string; aria: string },
  { shown: string; aria: string },
][] = [
  ["ctrl", { shown: "⌃", aria: "Control+" }, { shown: "⌃", aria: "Control+" }],
  ["mod", { shown: "⌘", aria: "Meta+" }, { shown: "Ctrl ", aria: "Control+" }],
  ["alt", { shown: "⌥", aria: "Alt+" }, { shown: "Alt ", aria: "Alt+" }],
  ["shift", { shown: "⇧", aria: "Shift+" }, { shown: "Shift ", aria: "Shift+" }],
];

/** The keys held with a key, as the page shows them and as `aria-keyshortcuts` names them. */
function heldKeys(held: Pick<Partial<ActionKey>, "shift" | "mod" | "ctrl" | "alt">) {
  const names = HELD.filter(([which]) => held[which]).map(([, mac, other]) =>
    apple ? mac : other,
  );
  return {
    shown: names.map((name) => name.shown).join(""),
    aria: names.map((name) => name.aria).join(""),
  };
}

/** A key as `ActionKey` holds it, shown as the page shows keys: T, ⇧T (Shift T), ⌘Z, Esc, ↓. */
export function bind(key: string, options: Omit<Partial<ActionKey>, "key"> = {}): ActionKey {
  const name = NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  const held = heldKeys(options);
  const shown = `${held.shown}${name}`;
  // "+" joins the keys of a combination in aria-keyshortcuts, so the plus key itself is "Plus".
  const aria = `${held.aria}${key === "+" ? "Plus" : key.length === 1 ? key.toUpperCase() : key}`;
  return {
    key,
    ...options,
    display: options.display ?? shown,
    ...(options.sequence ? {} : { aria: options.aria ?? aria }),
  };
}

/**
 * A key held with Cmd on an Apple platform and with Alt elsewhere (review ruling 5): off a Mac,
 * Ctrl with J is the browser's Downloads and Ctrl with Shift and I its developer tools, so a chord
 * the browser owns moves from Ctrl to Alt. The palette's ⌘K stays Ctrl K off a Mac, as Linear's
 * does. `onApple` is the platform, which a test names.
 */
export function commandOrAlt(
  key: string,
  options: Omit<Partial<ActionKey>, "key" | "mod" | "alt"> = {},
  onApple = apple,
): ActionKey {
  return bind(key, onApple ? { ...options, mod: true } : { ...options, alt: true });
}

/**
 * Expand to fill the page, one key for New case's Expand and Fullscreen insights: ⌃⇧F on a Mac,
 * Linear's key for both, a Control the registry holds apart from Cmd there. Off a Mac it is Alt
 * Shift K: Ctrl Shift F opens Firefox's Add-ons Manager (its key definitions in its source, read 8
 * November 2026), and a chord the browser owns moves from Ctrl to Alt (interaction standard KB-3);
 * Alt Shift F is Linear's Clear all filters, and Ctrl Shift K is Firefox's Web Console and Edge's
 * Duplicate tab.
 */
export const EXPAND_KEY = apple
  ? bind("f", { ctrl: true, shift: true })
  : bind("k", { alt: true, shift: true });

/** `[` folds the sidebar and unfolds it, as Linear's "Collapse navigation sidebar" does. */
export const SIDEBAR_KEY = bind("[");

// Single-key shortcuts (interaction standard KB-7, WCAG 2.1.4): on unless the person turned them
// off in Preferences; the shell sets this from their session.
let singleKeys = true;
const singleKeyWatchers = new Set<() => void>();

/** Turns the page's single-character keys on or off, as the person's preference says. */
export function setSingleKeys(on: boolean) {
  if (on === singleKeys) return;
  singleKeys = on;
  for (const watcher of singleKeyWatchers) watcher();
}

/**
 * Whether single-character keys are on now, for a component that hears its own keys while it has
 * focus (a list's rows, the document viewer, the decision's digits): off, it hears none (KB-7).
 */
export const singleKeysOn = () => singleKeys;

/**
 * A key that is one character typed with no Ctrl, Cmd, or Alt, alone or after others (G then W,
 * Shift with H, ?), which WCAG 2.1.4 asks a person be able to turn off; a named key (Escape, an
 * arrow, Enter, F10) is not one.
 */
export const isSingleKey = (key: ActionKey) =>
  !key.mod && !key.alt && (key.key.length === 1 || !!key.sequence);

/** The actions whose keys are heard: all, or with single keys off, those held with a modifier (KB-7). */
export const heard = (actions: Action[], singleKeysOn: boolean): Action[] =>
  singleKeysOn ? actions : actions.filter((a) => !a.key || !isSingleKey(a.key));

/** Whether single-character keys are on, kept current as the preference changes. */
export const useSingleKeys = () =>
  useSyncExternalStore(
    (watch) => {
      singleKeyWatchers.add(watch);
      return () => singleKeyWatchers.delete(watch);
    },
    () => singleKeys,
    () => true,
  );

/** `key` as the page shows it where it acts, or nothing while single keys are off and it is one. */
export function useKeyShown(key: ActionKey): ActionKey | undefined {
  const on = useSingleKeys();
  return on || !isSingleKey(key) ? key : undefined;
}

/** G then I goes to the Inbox, G then W to My work, G then S to Settings, and G then C to the cases of the Project shown, as in Linear. */
export const GO_KEYS = {
  inbox: bind("i", { sequence: ["g"] }),
  work: bind("w", { sequence: ["g"] }),
  settings: bind("s", { sequence: ["g"] }),
  cases: bind("c", { sequence: ["g"] }),
  /** Home: the reader's home view, as their preference, the organization's, or the Inbox has it (wave 7). */
  home: bind("h", { sequence: ["g"] }),
};

/** C on a Project's case list opens New case, as Linear's C opens a new issue (CL-7). */
export const NEW_CASE_KEY = bind("c");

/** The keys pressed in turn: the sequence's, then the key's own. */
export const keyParts = (key: ActionKey) => [
  ...(key.sequence ?? []).map((k) => k.toUpperCase()),
  key.display,
];

/** Actions under `group` in the palette, of the page and going somewhere unless they say. */
export const inGroup = (
  group: string,
  items: (Omit<Action, "group" | "scope" | "kind"> & Partial<Pick<Action, "scope" | "kind">>)[],
): Action[] => items.map((item) => ({ scope: "page", kind: "navigate", ...item, group }));

// The registry: each caller's latest actions, in the order the callers first rendered.
type Entry = { order: number; current: readonly Action[] };
const entries = new Set<Entry>();
let orders = 0;

/** Offers `actions` while the caller is shown; each render's are the ones in force. */
export function useActions(actions: readonly Action[]) {
  // Rendering runs from the outside in, so an inner component takes a later order.
  const [entry] = useState<Entry>(() => ({ order: ++orders, current: actions }));
  useEffect(() => {
    entry.current = actions;
  });
  useEffect(() => {
    entries.add(entry);
    return () => {
      entries.delete(entry);
    };
  }, [entry]);
}

/** Every action registered, each caller's together, the innermost caller's first. */
export const registered = (): Action[][] =>
  [...entries].sort((a, b) => b.order - a.order).map((entry) => [...entry.current]);

/** Every action registered, in the order they were registered. */
const everyAction = () => [...entries].flatMap((entry) => entry.current);

// Keys.

/** A key pressed on the page, as the registry matches it. */
export interface Chord {
  key: string;
  shift: boolean;
  /** Held with Cmd on a Mac, with Ctrl elsewhere. */
  mod: boolean;
  /** Held with Control on a Mac, apart from Cmd, as the palette tells them apart. */
  ctrl?: boolean;
  /**
   * Held with Meta off a Mac (the Windows key, Linux's Super, ChromeOS's Search), which no key
   * names, so Meta with a letter is never the letter alone.
   */
  meta?: boolean;
  /** Held with Alt, and where on the keyboard the key is (`KeyboardEvent.code`), which Alt keys match. */
  alt?: boolean;
  code?: string;
  noControl: boolean;
}

type PressedKey = Pick<
  KeyboardEvent,
  "key" | "defaultPrevented" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
> & { target: EventTarget | null; code?: string };

/**
 * Where keys belong to something else: a field, a dialog, a menu, a list box, or what is inert. A
 * menu Base UI has closed (`data-closed`) is not one: it fades out still holding focus on the item
 * chosen, and a key pressed meanwhile is the page's, as Escape clearing the selection Select made.
 */
const FENCED =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"], [role="menu"]:not([data-closed]), [role="listbox"], [role="combobox"], [inert]';

const elementOf = (target: EventTarget | null) =>
  typeof Element !== "undefined" && target instanceof Element ? target : null;

/**
 * A press something else already took, or composing text; or held with Alt and Ctrl or Cmd
 * together, which the system and the browser keep.
 */
const taken = (event: PressedKey) =>
  event.defaultPrevented || event.isComposing || (event.altKey && (event.ctrlKey || event.metaKey));

/**
 * The same for the page's own keys, which take Alt with a letter alone (⌥U) and leave Alt with any
 * other key to the browser; an element that hears its own keys may bind Alt with an arrow.
 */
const heldOrTaken = (event: PressedKey) =>
  taken(event) || (event.altKey && !/^Key[A-Z]$/.test(event.code ?? ""));

/**
 * No control: the page's body, its content, or a heading that takes focus to be read from (a
 * requirement's name), where the arrows would only scroll and Enter does nothing.
 */
const noControl = (target: Element | null) =>
  !target ||
  target === document.body ||
  target.id === "main" ||
  (/^H[1-6]$/.test(target.tagName) && (target as HTMLElement).tabIndex === -1);

/**
 * The keys held with a press: Cmd and Control apart on a Mac; Ctrl elsewhere, with Meta there held
 * apart as a key no action names; and Alt by place.
 */
const heldWith = (event: PressedKey, onApple: boolean) => ({
  mod: onApple ? event.metaKey : event.ctrlKey,
  ...(onApple && event.ctrlKey ? { ctrl: true } : {}),
  ...(!onApple && event.metaKey ? { meta: true } : {}),
  ...(event.altKey ? { alt: true, code: event.code } : {}),
});

/**
 * The key pressed, unless it is not the page's: one something before took, held with Alt,
 * composing text, or pressed in a field, a dialog, or a menu. The menu key is Shift with F10. On a
 * Mac Cmd is `mod` and Control is `ctrl`, so ⌃⇧F is not ⌘⇧F, as Linear and the palette hold them
 * apart; elsewhere Ctrl is `mod`. `onApple` is the platform, which a test names.
 */
export function chordOf(event: PressedKey, onApple = apple): Chord | undefined {
  if (heldOrTaken(event)) return undefined;
  const target = elementOf(event.target);
  if (target?.closest(FENCED)) return undefined;
  const menu = event.key === "ContextMenu";
  return {
    key: menu ? "F10" : event.key,
    shift: menu || event.shiftKey,
    ...heldWith(event, onApple),
    noControl: noControl(target),
  };
}

/**
 * Whether a key pressed where its own element hears it, in a dialog the registry leaves alone, is
 * `key`, held as the registry reads it: New case's Expand while typing too, and Alt with an arrow
 * on an Advanced filter row's handle.
 */
export function pressed(key: ActionKey, event: PressedKey, onApple = apple) {
  if (taken(event)) return false;
  return answers(
    { ...key, local: false },
    {
      key: event.key,
      shift: event.shiftKey,
      ...heldWith(event, onApple),
      noControl: true,
    },
  );
}

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * Whether an Alt key is the one pressed: a letter by its place, since macOS types another
 * character under Alt (⌥U is ¨); a named key, an arrow, by the key.
 */
const altAnswers = (key: ActionKey, chord: Chord) =>
  (key.key.length > 1 ? chord.key === key.key : chord.code === `Key${key.key.toUpperCase()}`) &&
  !!key.shift === chord.shift;

/** Whether `key` is the one pressed, after the keys `typed` before it. */
export function answers(key: ActionKey, chord: Chord, typed: readonly string[] = []) {
  if (key.local || chord.meta || !!key.alt !== !!chord.alt || !!key.ctrl !== !!chord.ctrl)
    return false;
  if (key.alt) return altAnswers(key, chord);
  // With Ctrl, Cmd or Control a letter is the same key whatever case Shift types it in (Shift,
  // Cmd, Z).
  const sameKey =
    (key.mod || key.ctrl) && key.key.length === 1
      ? key.key.toLowerCase() === chord.key.toLowerCase()
      : key.key === chord.key;
  if (!sameKey || !!key.mod !== chord.mod) return false;
  const exact = /^[a-z]$/i.test(key.key) || key.key.length > 1;
  if (exact && !!key.shift !== chord.shift) return false;
  if (key.fromNoControl && !chord.noControl) return false;
  return sameKeys(key.sequence ?? [], typed);
}

/** Shown on the page: laid out, and not under what covers it. */
export const onScreen = (element: HTMLElement | null | undefined) =>
  !!element?.checkVisibility?.({ visibilityProperty: true }) && !element.closest("[inert]");

/** Whether `element` is the list's current row, in it, or holds it. */
const current = (element: HTMLElement | null) =>
  !!(element?.closest("[data-active]") || element?.querySelector("[data-active]"));

/** Whether an action is not a row's, or is the current row's: the help lists that row's alone. */
export const ofCurrentRow = (action: Action) =>
  action.scope !== "row" || !action.element || current(action.element());

/**
 * How near the reader each scope is, which orders the palette's groups: the rows selected, then the
 * current row, then the requirement open, then the page and the app, as Linear's Cmd-K leads with
 * the focused issue's actions.
 */
const NEARNESS: Record<ActionScope, number> = {
  selection: 3,
  row: 2,
  requirement: 1,
  page: 0,
  global: 0,
};

/** Groups of actions, the nearest the reader first (`NEARNESS`), each kept in its order otherwise. */
export function nearestFirst<T extends { items: readonly Pick<Action, "scope">[] }>(
  groups: readonly T[],
): T[] {
  const near = (group: T) => Math.max(0, ...group.items.map((item) => NEARNESS[item.scope]));
  return groups
    .map((group, index) => ({ group, index, near: near(group) }))
    .sort((a, b) => b.near - a.near || a.index - b.index)
    .map(({ group }) => group);
}

/** Whether an action may act now: enabled, its control shown, and a row's on the current row. */
function inForce(action: Action, shown: (element: HTMLElement | null) => boolean) {
  if (action.enabled === false) return false;
  if (!action.element) return true;
  const element = action.element();
  if (action.scope === "row" && !current(element)) return false;
  return shown(element);
}

/** The action in force that answers the key, of the highest rank, the latest of equals. */
export function actionFor(
  actions: Iterable<Action>,
  chord: Chord,
  shown: (element: HTMLElement | null) => boolean,
  typed: readonly string[] = [],
): Action | undefined {
  let found: Action | undefined;
  for (const action of actions) {
    if (!action.key || !answers(action.key, chord, typed) || !inForce(action, shown)) continue;
    if (!found || (action.rank ?? 0) >= (found.rank ?? 0)) found = action;
  }
  return found;
}

/** How long the next key of a sequence is waited for, as Linear waits for G's. */
export const SEQUENCE_MS = 1200;

/** The keys of a sequence pressed so far, and when the last was. */
export interface Pending {
  keys: string[];
  at: number;
}

/**
 * What a key does at `now` after the sequence `pending`: the action it completes, else the action
 * it has on its own, else the start of a sequence, which is waited on; a sequence past its window
 * is forgotten.
 */
export function resolve(
  actions: readonly Action[],
  chord: Chord,
  pending: Pending | undefined,
  now: number,
  shown: (element: HTMLElement | null) => boolean,
): { action?: Action; pending?: Pending } {
  const typed = pending && now - pending.at <= SEQUENCE_MS ? pending.keys : [];
  const completed = typed.length ? actionFor(actions, chord, shown, typed) : undefined;
  const action = completed ?? actionFor(actions, chord, shown);
  if (action) return { action };
  const keys = [...typed, chord.key];
  const starts = actions.some(
    (a) =>
      a.key?.sequence &&
      !chord.shift &&
      !chord.mod &&
      sameKeys(a.key.sequence.slice(0, keys.length), keys) &&
      inForce(a, shown),
  );
  return starts ? { pending: { keys, at: now } } : {};
}

/**
 * The layers Escape closes, the topmost first: a menu and a dialog close themselves; then the
 * document open, the rows selected, the row chosen beside My work's list, and the requirement open;
 * last, on a case with nothing open over it, back to the list it was opened from, as Linear's
 * "Back: Esc".
 */
export const ESCAPE_RANK = {
  document: 5,
  selected: 4,
  chosen: 3,
  requirement: 2,
  back: 1,
} as const;

let pending: Pending | undefined;

/** Whether an action writes: a soft write or a command, which a key held down sends once. */
const writes = (action: Action) => action.kind === "soft" || action.kind === "command";

/** Whether Enter on an action at rest is safe: it goes somewhere or moves focus, and can run. */
const leads = (action: Action) => !writes(action) && action.enabled !== false;

/**
 * Groups of actions as the palette opens, nothing that writes first: Enter on the list as it opens
 * takes its first item (as Linear's and Slack's do), so that item only goes somewhere or moves
 * focus, never downloads an export or signs out, and can run (DECISIONS.md, The command palette
 * highlights its first item). In each group what goes or focuses leads, a disabled one after the
 * rest, and a write comes last, as a destructive act does in a menu; the first group led by one
 * that can run moves above the groups before it. `safe` says whether anything leads that can run
 * and does not write; a list without one highlights nothing, and takes no Enter, until the reader
 * moves or types.
 */
export function writesLast<Group extends { items: readonly Action[] }>(
  groups: readonly Group[],
): { groups: Group[]; safe: boolean } {
  const sorted = groups.map((group) => ({
    ...group,
    items: [
      ...group.items.filter(leads),
      ...group.items.filter((a) => !writes(a) && !leads(a)),
      ...group.items.filter(writes),
    ],
  }));
  const lead = sorted.findIndex((group) => group.items[0] && leads(group.items[0]));
  if (lead < 0) return { groups: sorted, safe: false };
  return {
    groups: [sorted[lead] as Group, ...sorted.slice(0, lead), ...sorted.slice(lead + 1)],
    safe: true,
  };
}

// Once, after React's own handlers, so a row or the document viewer that took the key has already
// prevented it.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    const chord = chordOf(event);
    if (!chord) return;
    const next = resolve(
      heard(everyAction(), singleKeys),
      chord,
      pending,
      event.timeStamp,
      onScreen,
    );
    pending = next.pending;
    if (pending) return event.preventDefault();
    const { action } = next;
    // A write's key held down sends once.
    if (!action || (event.repeat && writes(action))) return;
    event.preventDefault();
    void action.run();
  });
}
