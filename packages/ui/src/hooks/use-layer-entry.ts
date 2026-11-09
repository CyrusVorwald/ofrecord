import {
  afterLayerSteps,
  currentLayer,
  enterLayer,
  leaveLayer,
  onLayerPop,
} from "@ofrecord/ui/lib/layer-history";
import * as React from "react";

/**
 * A layer's own history entry (interaction standard CT-4, CT-7), the one hook every dialog, sheet,
 * popover and menu that Back closes uses: while `on`, an entry on the same address is the layer's,
 * Back pops it and `close` runs, and closing it any other way steps the entry back off
 * (`lib/layer-history.ts`, which also makes a navigation from the layer take the entry's place and
 * waits a navigation or another layer out until a step back has landed, so no caller waits by
 * hand).
 *
 * A menu's sheet holds an item pressed on it until its entry is popped (`onClickCapture`), then
 * presses it again: an item that navigates then goes from the page's own entry, and one that opens
 * a dialog pushes the dialog's entry after the sheet's is gone. An item marked `data-in-gesture`
 * (Copy link: iOS lets the clipboard be written only inside the tap), or one that keeps the menu
 * open (`data-keeps-open`, a write saying "Exporting…" on itself), acts at once, and the menu's
 * close pops the entry as Escape does. A choice made another way, as a combobox's option, waits the
 * same way through `hold`. `close` answers `false` when the layer refuses to close (its act is
 * out): it keeps an entry then, so the next Back finds it again. A navigation from inside the
 * layers closes each of them.
 */
export function useLayerEntry(on: boolean, close: () => unknown) {
  const id = React.useId();
  const closeRef = React.useRef(close);
  React.useLayoutEffect(() => {
    closeRef.current = close;
  });
  // An item pressed, clicked again once the entry is popped, or a choice to make then.
  const held = React.useRef<HTMLElement | (() => void) | null>(null);
  const replaying = React.useRef(false);
  React.useEffect(() => {
    if (!on) return;
    enterLayer(id);
    const stop = onLayerPop((event) => {
      // A navigation from inside layers closes each of them; their entries are gone or skipped.
      if (event === "navigate") {
        held.current = null;
        closeRef.current();
        return;
      }
      if (currentLayer() === id) return;
      const item = held.current;
      held.current = null;
      if (typeof item === "function") item();
      else if (item?.isConnected) {
        replaying.current = true;
        item.click();
        replaying.current = false;
      }
      // A layer that refuses to close (its act is out) keeps an entry for the next Back (M4).
      if (closeRef.current() === false) enterLayer(id);
    });
    return () => {
      stop();
      const pending = held.current;
      held.current = null;
      // A choice held while the layer closes on its own (a combobox closes as a value is chosen):
      // its step back is already on its way, so the choice is made once it lands.
      if (typeof pending === "function") afterLayerSteps(pending);
      else leaveLayer(id);
    };
  }, [on, id]);
  /**
   * On a menu's sheet: holds an item's press until the sheet's entry is popped. A second press
   * while one is held is dropped, so the entry is stepped back once (re-check R2-4).
   */
  const onClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (!on || replaying.current) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>("[role=menuitem]");
    if (!item || item.hasAttribute("aria-haspopup") || item.hasAttribute("data-disabled")) return;
    if (held.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // Copy link acts inside the tap, and a write that keeps the menu open acts in place.
    if (item.hasAttribute("data-in-gesture") || item.hasAttribute("data-keeps-open")) return;
    if (currentLayer() !== id) return;
    event.preventDefault();
    event.stopPropagation();
    held.current = item;
    leaveLayer(id);
  };
  /**
   * A choice made on the sheet another way than an item's press, as a combobox's option chosen by
   * a press or by Enter: made once the sheet's entry is popped. At once while no entry is current.
   */
  const hold = (choose: () => void) => {
    if (!on || currentLayer() !== id) return choose();
    if (held.current) return;
    held.current = choose;
    leaveLayer(id);
  };
  return { onClickCapture, hold };
}

/**
 * `value` as it stood when `open` last turned true: whether a layer takes an entry is decided as it
 * opens (a phone's width), so turning the phone while it is open neither drops nor pushes one.
 */
export function useAtOpen<T>(open: boolean, value: T): T {
  // Kept in state, as React keeps what an earlier render saw: set as `open` turns true.
  const [held, setHeld] = React.useState({ was: false, at: value });
  if (open !== held.was) {
    const next = { was: open, at: open ? value : held.at };
    setHeld(next);
    return open ? next.at : value;
  }
  return open ? held.at : value;
}
