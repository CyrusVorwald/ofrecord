import {
  currentLayer,
  enterLayer,
  installedFirst,
  installLayerHistory,
  leaveLayer,
} from "@ofrecord/ui/lib/layer-history";
import { createBrowserHistory } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";

/**
 * The layers' history with the router's own history over it, as `router.tsx` makes them: the
 * layers' module wraps the browser's methods first and its popstate listener runs first, so a
 * navigation from an open layer takes the layer's entry's place, the router reads where it went,
 * and Back from there returns to the page in one step, the router following.
 */
describe("the layers' history under the router's", () => {
  installLayerHistory();
  const router = createBrowserHistory();
  /** Where the router believes the tab is, once a pending push is written. */
  const routerAt = () => {
    router.flush();
    return router.location.pathname;
  };

  it("is installed over the browser's own methods, before the router wrapped them", () => {
    expect(installedFirst()).toBe(true);
  });

  it("lets a navigation from an open layer take its entry's place, and Back return to the page", async () => {
    router.push("/cases");
    expect(routerAt()).toBe("/cases");
    const length = window.history.length;
    enterLayer("dialog");
    expect(currentLayer()).toBe("dialog");
    router.push("/cases/4");
    expect(routerAt()).toBe("/cases/4");
    expect([currentLayer(), window.history.length]).toEqual([undefined, length + 1]);
    leaveLayer("dialog");
    window.history.back();
    await vi.waitFor(() => expect(router.location.pathname).toBe("/cases"));
    expect(window.location.pathname).toBe("/cases");
  });

  it("holds a navigation asked for as a layer closes until its step back lands, the router agreeing", async () => {
    router.push("/inbox");
    routerAt();
    enterLayer("menu");
    leaveLayer("menu");
    router.push("/work");
    await vi.waitFor(() => expect(window.location.pathname).toBe("/work"));
    expect(router.location.pathname).toBe("/work");
    window.history.back();
    await vi.waitFor(() => expect(router.location.pathname).toBe("/inbox"));
  });
});
