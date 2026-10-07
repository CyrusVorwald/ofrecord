import { onlineManager } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

// TanStack Query starts online until an `offline` event; navigator.onLine is false only when the
// device is certainly offline, so a page that loads offline says so at once.
export const useOnline = (): boolean =>
  useSyncExternalStore(
    onlineManager.subscribe,
    () => onlineManager.isOnline() && navigator.onLine,
    () => true,
  );
