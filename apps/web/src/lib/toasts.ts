import { toast } from "@ofrecord/ui/components/toast";
import { useSyncExternalStore } from "react";

// What the app says once a reversible change is made, in a toast at the corner of the screen, with
// Undo for eight seconds, as Linear's, Gmail's, and Superhuman's do (docs/client-architecture.md,
// Toasts and undo). Problems are never said here: they stay at the control that caused them.

/** How long a toast stays, and so how long its Undo is offered: Linear's, about 8.5 s as measured. */
export const UNDO_MS = 8_000;

/** The toasts open with an Undo, the newest last, each with the press that undoes it. */
let undoable: { id: string; undo: () => void }[] = [];
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/**
 * Says `title` in a toast. With `undo`, it offers Undo, which Ctrl or Cmd with Z presses on the
 * newest; once the undo is done, a toast of its own says "Undone" over `title`, as Linear's "Undo
 * …" toast confirms one. An undo that could not be done answers `false` and says why itself.
 * `onClose` runs once it closes any other way: timed out, dismissed, or pushed out.
 */
export function say(title: string, options: { undo?: () => unknown; onClose?: () => void } = {}) {
  const { undo, onClose } = options;
  let undone = false;
  const press = async () => {
    if (undone) return;
    undone = true;
    toast.close(id);
    if ((await undo?.()) !== false)
      toast.add({ title: "Undone", description: title, timeout: UNDO_MS });
  };
  const id = toast.add({
    title,
    timeout: UNDO_MS,
    ...(undo ? { actionProps: { children: "Undo", onClick: () => void press() } } : {}),
    onClose: () => {
      undoable = undoable.filter((entry) => entry.id !== id);
      changed();
      if (!undone) onClose?.();
    },
  });
  if (undo) {
    undoable = [...undoable, { id, undo: () => void press() }];
    changed();
  }
  return id;
}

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
