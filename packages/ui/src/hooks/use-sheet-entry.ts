import * as React from "react";

/** The mark on a history entry a layer pushed as it opened, the web app's dialogs' too. */
const LAYER = "ofrecordLayer";

/**
 * A phone's menu sheet as a history entry of its own (interaction standard CT-7): opening it pushes
 * an entry on the same address, and Escape, the backdrop and Back all pop it, so Back closes the
 * sheet and leaves the page as it was. An item pressed while the entry is current is held until
 * the entry is popped, then pressed again: an item that navigates then pushes from the page's own
 * entry, so Back from where it went returns to the page, and one that opens a dialog pushes the
 * dialog's entry after the sheet's is gone. Nothing is closed and navigated away from in one tick.
 * Off unless `on`, as a menu anchored to its trigger on a wider screen pushes nothing.
 */
export function useSheetEntry(on: boolean, close: () => void) {
  const id = React.useId();
  const closeRef = React.useRef(close);
  closeRef.current = close;
  // An item pressed, clicked again once the entry is popped, or a choice to make then.
  const held = React.useRef<HTMLElement | (() => void) | null>(null);
  const replaying = React.useRef(false);
  React.useEffect(() => {
    if (!on) return;
    window.history.pushState({ ...window.history.state, [LAYER]: id }, "");
    const pushedOn = window.location.href;
    const onPop = () => {
      if (window.history.state?.[LAYER] === id) return;
      const item = held.current;
      held.current = null;
      if (typeof item === "function") item();
      else if (item?.isConnected) {
        replaying.current = true;
        item.click();
        replaying.current = false;
      }
      closeRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      const pending = held.current;
      held.current = null;
      window.removeEventListener("popstate", onPop);
      // A choice held while the sheet closes on its own (a combobox closes as a value is chosen):
      // its step back is already on its way, so it is made when that lands, and not stepped twice.
      if (typeof pending === "function") {
        const once = () => {
          window.removeEventListener("popstate", once);
          pending();
        };
        window.addEventListener("popstate", once);
        return;
      }
      if (window.history.state?.[LAYER] === id && window.location.href === pushedOn)
        window.history.back();
    };
  }, [on, id]);
  /**
   * On the sheet: holds an item's press until the sheet's entry is popped. A second press while
   * one is held is dropped, so the entry is stepped back once (re-check R2-4). An item marked
   * `data-in-gesture` (Copy link: iOS lets the clipboard be written only inside the tap) acts at
   * once, and the menu's close pops the entry as Escape does (R2-5); every other item is held,
   * since one that goes somewhere by its handler cannot be told from one that writes, and holding
   * a write costs only the pop.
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
    if (item.hasAttribute("data-in-gesture") || window.history.state?.[LAYER] !== id) return;
    event.preventDefault();
    event.stopPropagation();
    held.current = item;
    window.history.back();
  };
  /**
   * A choice made on the sheet another way than an item's press, as a combobox's option chosen
   * by a press or by Enter: made once the sheet's entry is popped, as a held item is, so a choice
   * that changes the address pushes from the page's own entry. At once while no entry is current.
   */
  const hold = (choose: () => void) => {
    if (!on || window.history.state?.[LAYER] !== id) return choose();
    if (held.current) return;
    held.current = choose;
    window.history.back();
  };
  return { onClickCapture, hold };
}
