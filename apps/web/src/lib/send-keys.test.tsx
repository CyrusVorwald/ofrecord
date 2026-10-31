import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import "../testing/render-hook";
import { onSendKey } from "./send-keys";

/** A form with its submit and the send key heard on it, the way a layer's form hears it. */
function sending() {
  const sent = vi.fn();
  const outer = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  act(() =>
    createRoot(host).render(
      // biome-ignore lint/a11y/noStaticElementInteractions: the region a page hears its keys on.
      <div onKeyDown={outer}>
        <form
          onKeyDown={onSendKey()}
          onSubmit={(e) => {
            e.preventDefault();
            sent();
          }}
        >
          <input />
          <button type="submit">Send</button>
        </form>
      </div>,
    ),
  );
  const field = host.querySelector("input") as HTMLInputElement;
  const press = (init: KeyboardEventInit & { keyCode?: number }) =>
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    });
  return { press, sent, outer };
}

describe("the send key (review m5)", () => {
  it("sends with Cmd or Ctrl and Enter, and keeps it from the page", () => {
    const { press, sent, outer } = sending();
    press({ key: "Enter", ctrlKey: true });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("sends nothing while a composition is open, and passes other keys on", () => {
    const { press, sent, outer } = sending();
    press({ key: "Enter", metaKey: true, isComposing: true });
    press({ key: "Enter", metaKey: true, keyCode: 229 });
    press({ key: "a" });
    expect(sent).not.toHaveBeenCalled();
    expect(outer).toHaveBeenCalledTimes(3);
  });
});
