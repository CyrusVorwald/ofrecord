import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TeamsTab } from "./teams-tab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const signIn = vi.hoisted(() => vi.fn<(view: string | null) => Promise<string>>());
vi.mock("@/lib/teams-tab", async (original) => ({
  ...(await original<typeof import("@/lib/teams-tab")>()),
  signInFromTeams: signIn,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  signIn.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Lets every answer already given reach the page. */
const answered = () => act(async () => {});

describe("OfRecord's tab in Teams (G-8)", () => {
  it("Try again opens the tab again", async () => {
    signIn.mockRejectedValueOnce(new Error("Teams did not answer")).mockResolvedValueOnce("/work");
    const go = vi.fn();
    act(() => root.render(<TeamsTab view={undefined} host="teams" go={go} />));
    await answered();
    expect(host.textContent).toContain("OfRecord could not sign you in from Teams.");
    const again = [...host.querySelectorAll("button")].find((b) => b.textContent === "Try again");
    act(() => again?.click());
    await answered();
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(go).toHaveBeenCalledWith("/work");
  });

  it("signs in once however often the page draws it", async () => {
    signIn.mockResolvedValue("/work");
    const draw = () =>
      act(() => root.render(<TeamsTab view={undefined} host="teams" go={() => {}} />));
    draw();
    draw();
    await answered();
    expect(signIn).toHaveBeenCalledTimes(1);
  });
});
