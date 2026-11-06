import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  afterLayerSteps,
  currentLayer,
  enterLayer,
  installLayerHistory,
  leaveLayer,
  onLayerPop,
  resetLayerHistoryForTest,
  stepPageBack,
} from "./layer-history.ts";

/** A navigation as the router writes one: its own state and index, never a layer's mark. */
let index = 0;
const navigate = (to: string) => {
  index += 1;
  window.history.pushState({ page: to, __TSR_index: index }, "", to);
};

/** Where the tab is: its path and query. */
const at = () => `${window.location.pathname}${window.location.search}`;

/** Resolves once the next Back this module hears has landed. */
const landing = () =>
  new Promise<void>((resolve) => {
    const stop = onLayerPop(() => {
      stop();
      resolve();
    });
  });

let start = "";

beforeEach(() => {
  installLayerHistory();
  start = at();
  navigate(`${start.split("?")[0]}?page=1`);
});

afterEach(() => {
  resetLayerHistoryForTest();
  window.history.replaceState(null, "", start);
});

describe("a layer's history entry", () => {
  it("is pushed on the same address, and Back pops it and leaves the page as it was", async () => {
    const page = at();
    const before = window.history.length;
    enterLayer("a");
    expect([currentLayer(), at(), window.history.length]).toEqual(["a", page, before + 1]);
    const back = landing();
    window.history.back();
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, page]);
    // Closed by that Back, the layer leaves nothing more to step.
    leaveLayer("a");
    expect(currentLayer()).toBeUndefined();
  });

  it("is stepped back off when the layer closes another way", async () => {
    const page = at();
    enterLayer("a");
    const back = landing();
    leaveLayer("a");
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("gives its place to a navigation from inside the layer, so Back from there returns to the page", async () => {
    const page = at();
    enterLayer("a");
    navigate("?page=2");
    expect([currentLayer(), at()]).toEqual([undefined, `${page.split("?")[0]}?page=2`]);
    const back = landing();
    window.history.back();
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("holds a navigation asked for as the layer closes until its step back has landed", async () => {
    const page = at();
    const path = page.split("?")[0];
    enterLayer("a");
    const back = landing();
    leaveLayer("a");
    navigate("?page=3");
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, `${path}?page=3`]);
    const again = landing();
    window.history.back();
    await again;
    expect(at()).toBe(page);
  });

  it("pushes the next layer's entry only once the closing one's step back has landed", async () => {
    const page = at();
    enterLayer("menu");
    const back = landing();
    leaveLayer("menu");
    enterLayer("dialog");
    await back;
    expect(currentLayer()).toBe("dialog");
    const again = landing();
    window.history.back();
    await again;
    expect([currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("drops a layer's entry still waiting to be pushed when it closes first", async () => {
    const page = at();
    enterLayer("menu");
    const back = landing();
    leaveLayer("menu");
    enterLayer("dialog");
    leaveLayer("dialog");
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("keeps an address a replace wrote while it was open once Back closes it", async () => {
    const path = at().split("?")[0];
    enterLayer("filter");
    window.history.replaceState({ page: "filtered" }, "", "?page=1&status=open");
    expect(currentLayer()).toBe("filter");
    const back = landing();
    window.history.back();
    await back;
    expect([currentLayer(), at()]).toEqual([undefined, `${path}?page=1&status=open`]);
  });

  it("steps over the entry of a layer that closed beneath another", async () => {
    const page = at();
    enterLayer("popover");
    enterLayer("question");
    leaveLayer("popover");
    expect(currentLayer()).toBe("question");
    leaveLayer("question");
    await expect.poll(() => [currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("runs what waits for the steps back once they have landed, at once when none is out", async () => {
    const ran: string[] = [];
    afterLayerSteps(() => ran.push("now"));
    expect(ran).toEqual(["now"]);
    enterLayer("a");
    const back = landing();
    leaveLayer("a");
    afterLayerSteps(() => ran.push("after"));
    expect(ran).toEqual(["now"]);
    await back;
    expect(ran).toEqual(["now", "after"]);
  });

  it("closes every open layer when the top one navigates, and Back from there skips their entries", async () => {
    const page = at();
    const heard: string[] = [];
    const stop = onLayerPop((event) => heard.push(event));
    const path = page.split("?")[0];
    enterLayer("popover");
    enterLayer("question");
    const before = window.history.length;
    navigate("?page=4");
    expect(heard).toEqual(["navigate"]);
    stop();
    // Both layers close as their components hear it; the place is pushed from the page's own
    // entry, so neither layer's entry is left in the tab.
    leaveLayer("question");
    leaveLayer("popover");
    await expect.poll(() => at()).toBe(`${path}?page=4`);
    expect(window.history.length).toBe(before - 1);
    window.history.back();
    await expect.poll(() => [currentLayer(), at()]).toEqual([undefined, page]);
    // And Forward returns to the place in one press.
    window.history.forward();
    await expect.poll(() => at()).toBe(`${path}?page=4`);
  });

  it("keeps the router off a Back during which a navigation was asked for, as a phone's menu in the sidebar sheet does", async () => {
    // As the router's history works (TanStack's): a push is written in a microtask, and its
    // popstate listener, added after this module's, reads where the tab is.
    const path = at().split("?")[0];
    let routerAt = at();
    const routerPush = (to: string) => {
      routerAt = to;
      queueMicrotask(() => window.history.pushState({ page: to, __TSR_index: 9 }, "", to));
    };
    const routerHeard: string[] = [];
    const routerListens = () => {
      routerHeard.push(at());
      routerAt = at();
    };
    window.addEventListener("popstate", routerListens);
    try {
      enterLayer("sheet");
      enterLayer("menu");
      // The menu's held item is pressed again once its entry is popped: it closes the sheet (React
      // runs the sheet's cleanup in a microtask) and navigates.
      const stop = onLayerPop(() => {
        stop();
        queueMicrotask(() => leaveLayer("sheet"));
        routerPush(`${path}?page=7`);
      });
      leaveLayer("menu");
      await expect.poll(() => at()).toBe(`${path}?page=7`);
      await expect.poll(() => currentLayer()).toBeUndefined();
      // The router never followed the Back to the page it was leaving, so it agrees with the tab.
      expect(routerHeard).toEqual([]);
      expect(routerAt).toBe(`${path}?page=7`);
      // And Back from there returns to the page in one press, the router following.
      window.history.back();
      await expect.poll(() => [at(), routerAt]).toEqual([`${path}?page=1`, `${path}?page=1`]);
    } finally {
      window.removeEventListener("popstate", routerListens);
    }
  });

  it("lets a navigation asked for during a Back, before the layer beneath closes, take that layer's entry", async () => {
    const path = at().split("?")[0];
    const routerHeard: string[] = [];
    const routerListens = () => routerHeard.push(at());
    window.addEventListener("popstate", routerListens);
    try {
      enterLayer("sheet");
      enterLayer("menu");
      // The other order: the push is written before the sheet's cleanup, so it replaces the
      // sheet's entry, which is current, and the sheet's close then has nothing to step.
      const stop = onLayerPop(() => {
        stop();
        queueMicrotask(() => {
          window.history.pushState({ page: 8, __TSR_index: 9 }, "", `${path}?page=8`);
          leaveLayer("sheet");
        });
      });
      leaveLayer("menu");
      await expect.poll(() => [currentLayer(), at()]).toEqual([undefined, `${path}?page=8`]);
      window.history.back();
      await expect.poll(() => at()).toBe(`${path}?page=1`);
      expect(routerHeard.at(-1)).toBe(`${path}?page=1`);
    } finally {
      window.removeEventListener("popstate", routerListens);
    }
  });

  it("takes the mark off an entry no open layer holds, as Forward onto a closed layer's lands", async () => {
    const page = at();
    enterLayer("a");
    const back = landing();
    window.history.back();
    await back;
    leaveLayer("a");
    window.history.forward();
    await expect.poll(() => [currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("passes every layer's entry a reload left, so one Back returns to the page before them", async () => {
    const page = at();
    // Entries as a tab reloaded with three stacked layers holds them: none of them open now.
    for (const [id, depth] of [
      ["one", 1],
      ["two", 2],
      ["three", 3],
    ] as const)
      window.history.pushState(
        { ...window.history.state, ofrecordLayer: id, ofrecordDepth: depth },
        "",
      );
    window.history.back();
    await expect.poll(() => [currentLayer(), at()]).toEqual([undefined, page]);
  });

  it("steps back a page's own entry as a form whose state is the address closes, settled once landed", async () => {
    const path = at().split("?")[0];
    navigate("?page=1&act=reassign");
    await stepPageBack();
    expect(at()).toBe(`${path}?page=1`);
  });
});
