import { describe, expect, it } from "vitest";
import { render } from "../testing/render.tsx";
import { useVisualViewport } from "./use-visual-viewport.ts";

function Sheet({ on }: { on: boolean }) {
  useVisualViewport(on);
  return null;
}

const height = () => document.documentElement.style.getPropertyValue("--vvh");

describe("the visual viewport's variables", () => {
  it("stay while any sheet still wants them, and go with the last", async () => {
    const form = await render(<Sheet on />);
    const picker = await render(<Sheet on />);
    expect(height()).not.toBe("");
    await picker.rerender(<Sheet on={false} />);
    expect(height()).not.toBe("");
    await form.rerender(<Sheet on={false} />);
    expect(height()).toBe("");
  });
});
