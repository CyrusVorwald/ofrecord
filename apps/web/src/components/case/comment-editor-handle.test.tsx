import { MarkdownParser } from "prosemirror-markdown";
import { act, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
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

  it("parses its initial markdown once", async () => {
    // The composer passes its words as `initial` on every keystroke; the editor reads `content`
    // only as it is made, so a parse per render would read the whole body at each key.
    const parse = vi.spyOn(MarkdownParser.prototype, "parse");
    const field = (initial: string) => (
      <CommentEditor
        id="field"
        label="Comment"
        placeholder="Leave a comment"
        initial={initial}
        onChange={noop}
        onSubmit={noop}
        onEscape={noop}
      />
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(field("one")));
      await act(async () => root.render(field("one two")));
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
