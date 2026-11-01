import { toast } from "@ofrecord/ui/components/toast";
import { useSyncExternalStore } from "react";

// What the app says once a reversible change is made, in a toast at the corner of the screen, with
// Undo for eight seconds, as Linear's, Gmail's, and Superhuman's do (docs/client-architecture.md,
// Toasts and undo). Problems are never said here: they stay at the control that caused them.

/** How long a toast stays, and so how long its Undo is offered: Linear's, about 8.5 s as measured. */
export const UNDO_MS = 8_000;

/** Every toast `say` has open, by id. */
const open = new Set<string>();
/** The open toast about each subject (`key`), which the next about it replaces. */
const bySubject = new Map<string, string>();

/** Closes every toast `say` has open, as a story does before it starts. */
export const closeEveryToast = () => {
  for (const id of [...open]) toast.close(id);
};

/** The toasts open with an Undo, the newest last, each with the press that undoes it. */
let undoable: { id: string; undo: () => void }[] = [];
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/**
 * Says `title` in a toast. With `undo`, it offers Undo, which Ctrl or Cmd with Z presses on the
 * newest; once the undo is done, a toast of its own names what it undid, "Undone: Done for Case 8",
 * as Linear's "Undo set priority of DX-44 to Urgent." names it. An undo that could not be done
 * answers `false` and says why itself. `onClose` runs once it closes any other way: timed out,
 * dismissed, or pushed out. `until` watches the change's subject and calls back once it is gone,
 * deleted elsewhere: the toast closes with its Undo, which never outlives what it would undo.
 */
export function say(
  title: string,
  options: {
    undo?: () => unknown;
    onClose?: () => void;
    until?: (gone: () => void) => () => void;
    /** A way to the change's subject, where it left the view: "View case" (wave 7). */
    action?: { label: string; run: () => void };
    /**
     * For a write whose effect the server holds for a window, ms within which the toast and its
     * Undo close however long a pause (a pointer on it, the window in the background) has held
     * its timer, so Undo never outlives the hold (review R2-S2).
     */
    deadline?: number;
    /**
     * What the toast is about, "process:<id>": the next toast about it replaces this one, so
     * "Archived X · Undo" never stays beside X restored another way (clarity critique).
     */
    key?: string;
  } = {},
) {
  const { undo, onClose, until, action, deadline, key } = options;
  const before = key === undefined ? undefined : bySubject.get(key);
  if (before !== undefined) toast.close(before);
  let undone = false;
  let expired = false;
  const press = async () => {
    if (undone || expired) return;
    undone = true;
    toast.close(id);
    if ((await undo?.()) !== false) toast.add({ title: `Undone: ${title}`, timeout: UNDO_MS });
  };
  let stop = () => {};
  const id = toast.add({
    title,
    timeout: UNDO_MS,
    ...(undo
      ? { actionProps: { children: "Undo", onClick: () => void press() } }
      : action
        ? { actionProps: { children: action.label, onClick: action.run } }
        : {}),
    onClose: () => {
      open.delete(id);
      if (key !== undefined && bySubject.get(key) === id) bySubject.delete(key);
      stop();
      undoable = undoable.filter((entry) => entry.id !== id);
      changed();
      if (!undone) onClose?.();
    },
  });
  open.add(id);
  if (key !== undefined) bySubject.set(key, id);
  if (undo) {
    undoable = [...undoable, { id, undo: () => void press() }];
    changed();
  }
  if (until)
    stop = until(() => {
      undone = true;
      toast.close(id);
    });
  if (deadline !== undefined) {
    // Past it, Undo is gone whatever the toast still shows: Z and a late press do nothing.
    const cut = setTimeout(() => {
      expired = true;
      undoable = undoable.filter((entry) => entry.id !== id);
      changed();
      toast.close(id);
    }, deadline);
    const was = stop;
    stop = () => {
      clearTimeout(cut);
      was();
    };
  }
  return id;
}

/**
 * Says `title` in a toast that stays while something is built for the reader elsewhere, as an
 * audit package is (wave 7, RL-12), and changes as the work does: `update` names where it stands
 * and, once done, what to do with it ("Download"); it then stays until dismissed, since the reader
 * may be away from the screen. It survives leaving the page within the app, as every toast does.
 */
export function sayWhile(title: string, onClose?: () => void) {
  const id: string = toast.add({
    title,
    timeout: 0,
    onClose: () => {
      open.delete(id);
      onClose?.();
    },
  });
  open.add(id);
  return {
    update: (next: string, action?: { label: string; run: () => void }) =>
      toast.update(id, {
        title: next,
        ...(action ? { actionProps: { children: action.label, onClick: action.run } } : {}),
      }),
  };
}

/** Closes a toast `say` opened, Undo and all, as one whose change the server refused. */
export const unsay = (id: string) => toast.close(id);

/** Presses the newest toast's Undo, if one is open. */
export const undoLatest = () => undoable.at(-1)?.undo();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Whether a toast offers Undo now. */
export const useMayUndo = () =>
  useSyncExternalStore(
    subscribe,
    () => undoable.length > 0,
    () => false,
  );

/** Layers closing now, whose toasts wait (`afterLayers`). */
let closing = 0;
const waiting: (() => void)[] = [];

/** A sheet or dialog has begun to close: a toast said meanwhile waits for `layerClosed`. */
export function layerClosing() {
  closing++;
}

/** The layer has finished closing (Base UI's `onOpenChangeComplete`): what waited is said. */
export function layerClosed() {
  closing = Math.max(0, closing - 1);
  if (closing === 0) for (const then of waiting.splice(0)) then();
}

/**
 * Runs `then`, a toast, once a layer closing in the same press has gone, else at once, so a toast
 * said by a press inside a closing sheet is never under it (NT-1; the process editor's Remove on a
 * phone, eow-a review N3). At most half a second later, should the layer never say it closed.
 */
export function afterLayers(then: () => void) {
  requestAnimationFrame(() => {
    if (closing === 0) return then();
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      then();
    };
    waiting.push(once);
    setTimeout(once, 500);
  });
}
