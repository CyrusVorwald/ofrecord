import { useSyncExternalStore } from "react";

/**
 * Whether something the whole app opens is open, kept outside React so a key heard from the moment
 * the shell's code loads can open it before it has mounted: the palette, the shortcut help.
 */
export function openState() {
  let open = false;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    isOpen: () => open,
    setOpen: (next: boolean) => {
      open = next;
      for (const listener of listeners) listener();
    },
    useOpen: () =>
      useSyncExternalStore(
        subscribe,
        () => open,
        () => false,
      ),
  };
}
