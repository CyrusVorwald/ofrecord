// Undo and redo over an editor's draft (wave 7, AU-2; docs/client/process-editor.md, The process
// editor): the values the draft held before each change and after each undo, local to the editing
// session, so an undo changes the draft and never a saved version. Linear keeps 100 (its
// `recover-undo` flow); so does this.

/** How many changes back an undo reaches. */
export const HISTORY_LIMIT = 100;

/** A change as it is said and undone: its words, and where focus goes after its undo and redo. */
export interface Act {
  /** What it did, as its toast says it: "Removed Budget review". */
  said: string;
  /** The elements focus goes to once it is undone, the first shown: the card that came back. */
  undoFocus?: string | readonly string[] | undefined;
  /** The elements focus goes to once it is done again, the first shown. */
  redoFocus?: string | readonly string[] | undefined;
}

/** One step: the draft on the other side of a change, the change, and the control that made it. */
interface Step<T> {
  id: number;
  value: T;
  act: Act;
  /** The control a typed change came from; a change with no act of its own folds into its step. */
  from?: string | undefined;
  /** Whether the change named its act, as Remove does, or was typed into a field. */
  named: boolean;
}

export interface History<T> {
  past: Step<T>[];
  future: Step<T>[];
  /** The id the next step takes. */
  next: number;
}

/**
 * A history with nothing to undo or redo, whose step ids go on from `next`, so a toast left open
 * from before a reset never matches a later step.
 */
export const emptyHistory = <T>(next = 1): History<T> => ({ past: [], future: [], next });

/**
 * What a draft arriving from another device does to this tab's (AU-11): adopted at once while this
 * tab has changed nothing since it opened or last took one, else a choice the person makes, as the
 * intake form does for another tab; nothing when it equals what this tab holds.
 */
export function arrivalOf<T>(
  arrived: T,
  current: T,
  changedHere: boolean,
  same: (a: T, b: T) => boolean,
): "none" | "adopt" | "ask" {
  if (same(arrived, current)) return "none";
  return changedHere ? "ask" : "adopt";
}

/**
 * The history once the draft changed from `before`: a step that names its act stands alone; a
 * typed change from the same control as the step before it, which named none, folds into that
 * step, so undo takes back what was typed there, not one key. A new change drops what was undone.
 */
export function recorded<T>(
  history: History<T>,
  before: T,
  change: { act?: Act | undefined; from?: string | undefined; label?: string | undefined },
): History<T> {
  const last = history.past.at(-1);
  if (!change.act && last && !last.named && change.from && last.from === change.from)
    return { ...history, future: [] };
  const step: Step<T> = {
    id: history.next,
    value: before,
    act: change.act ?? {
      said: change.label ? `change to ${change.label}` : "change",
      undoFocus: change.from,
      redoFocus: change.from,
    },
    from: change.from,
    named: !!change.act,
  };
  return {
    past: [...history.past, step].slice(-HISTORY_LIMIT),
    future: [],
    next: history.next + 1,
  };
}

/** Undoes the newest step from `current`: the value it brings back, the step, and the history after. */
export function undone<T>(history: History<T>, current: T) {
  const step = history.past.at(-1);
  if (!step) return null;
  return {
    value: step.value,
    step,
    history: {
      ...history,
      past: history.past.slice(0, -1),
      future: [...history.future, { ...step, value: current }],
    },
  };
}

/** Does again the newest step undone from `current`, as `undone` undoes one. */
export function redone<T>(history: History<T>, current: T) {
  const step = history.future.at(-1);
  if (!step) return null;
  return {
    value: step.value,
    step,
    history: {
      ...history,
      past: [...history.past, { ...step, value: current }],
      future: history.future.slice(0, -1),
    },
  };
}
