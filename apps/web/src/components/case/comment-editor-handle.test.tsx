import { act, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import "../../testing/render-hook";
import { CommentEditor, type CommentEditorHandle } from "./comment-editor";

const noop = () => undefined;
// jsdom has no media queries; the field asks whether it is on a phone.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    addEventListener: noop,
    removeEventListener: noop,
  }) as unknown as MediaQueryList;

describe("the comment field's handle", () => {
  it("keeps words set before the editor exists and shows them once it does", async () => {
    // A read of unsent words that lands while the editor is being made, as after a reload: the
    // parent's layout effect runs before the editor's own, so the handle has no editor yet.
    function Field() {
      const handle = useRef<CommentEditorHandle>(null);
      useLayoutEffect(() => handle.current?.setMarkdown("Half a thought"), []);
      return (
        <CommentEditor
          ref={handle}
          id="field"
          label="Comment"
          placeholder="Leave a comment"
          initial=""
          onChange={noop}
          onSubmit={noop}
          onEscape={noop}
        />
      );
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Field />));
    expect(host.querySelector('[role="textbox"]')?.textContent).toBe("Half a thought");
    await act(async () => root.unmount());
    host.remove();
  });
});
