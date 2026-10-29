import { Button } from "@ofrecord/ui/components/button";
import {
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  toast,
  useToastManager,
} from "@ofrecord/ui/components/toast";
import { useMemo } from "react";
import { type Action, bind, useActions } from "@/lib/actions";
import { undoLatest, useMayUndo } from "@/lib/toasts";

/** Ctrl or Cmd with Z presses the newest toast's Undo, as in Linear and Gmail. */
const UNDO_KEY = bind("z", { mod: true });

/**
 * The app's one place for toasts (`say` in `src/lib/toasts.ts`), read politely by a screen reader:
 * bottom right from 768 px, as Linear's, and on a phone across the bottom, above the decision's
 * bar, and above the bar of rows selected while it is held. Several stack, the newest in front, and spread out while the pointer is over them or focus
 * is in them, so each one's words and Undo can be read. F6 reaches it from the keyboard, and Ctrl
 * or Cmd with Z presses the newest Undo.
 */
export function Toaster() {
  const mayUndo = useMayUndo();
  // Registered only while a toast offers Undo, so the shortcut help never lists an Undo that does
  // nothing there (AUT-X1).
  useActions(
    useMemo<Action[]>(
      () =>
        mayUndo
          ? [
              {
                id: "undo",
                label: "Undo",
                key: UNDO_KEY,
                scope: "global",
                kind: "soft",
                run: undoLatest,
              },
            ]
          : [],
      [mayUndo],
    ),
  );
  return (
    <ToastProvider toastManager={toast}>
      <ToastPortal>
        {/*
          Above every layer (z-60 over their 50), as Linear's toasts are: a toast said by a press in
          a sheet that is closing, as the process editor's Remove on a phone, was under the sheet
          until it had gone (end of wave 7).
        */}
        <ToastViewport className="z-60 max-md:bottom-safe-20 in-data-rows-selected:bottom-20 in-data-save-bar:bottom-28 max-md:in-data-rows-selected:bottom-48 max-md:in-data-save-bar:bottom-44">
          <Toasts />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  );
}

function Toasts() {
  const { toasts } = useToastManager();
  return toasts.map((item) => (
    <Toast key={item.id} toast={item} className="rounded-lg motion-reduce:transition-none">
      <ToastContent className="gap-2 py-2 pr-2 pl-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <ToastTitle />
          <ToastDescription />
        </div>
        <ToastAction render={<Button variant="outline" size="sm" touch />} />
        <ToastClose aria-label="Dismiss" render={<Button variant="ghost" size="icon-sm" touch />} />
      </ToastContent>
    </Toast>
  ));
}
