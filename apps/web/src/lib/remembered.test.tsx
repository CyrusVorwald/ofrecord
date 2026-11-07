import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { session } from "@/testing/stories";
import { useBriefStream } from "./brief";
import { forgetBrowser, openGroups, recall, remember, shownProject } from "./remembered";
import { sessionOptions } from "./session";

const p = (id: string, slug: string) => ({ id, slug });
const purchasing = p("1", "purchasing");
const finance = p("2", "finance");
const archived = p("3", "old");

describe("shownProject", () => {
  it("is the page's Project, an archived one too", () => {
    expect(shownProject([purchasing, finance, archived], [purchasing, finance], "old", "2")).toBe(
      archived,
    );
  });

  it("off a Project's page, is the one last shown while it is open", () => {
    expect(shownProject([purchasing, finance], [purchasing, finance], undefined, "2")).toBe(
      finance,
    );
  });

  it("is the first open one when the last is gone or none was kept", () => {
    expect(shownProject([purchasing, archived], [purchasing], undefined, "3")).toBe(purchasing);
    expect(shownProject([purchasing], [purchasing], undefined, undefined)).toBe(purchasing);
    expect(shownProject([], [], undefined, undefined)).toBeUndefined();
  });
});

describe("recall and remember", () => {
  afterEach(() => localStorage.clear());

  it("keep a value for the reader alone", () => {
    const ada = session();
    expect(recall(ada, "folded")).toBeUndefined();
    remember(ada, "folded", true);
    expect(recall(ada, "folded")).toBe(true);
    const other = { ...ada, actor: { ...ada.actor, id: "someone-else" } };
    expect(recall(other, "folded")).toBeUndefined();
  });

  it("read what does not parse as nothing kept", () => {
    const ada = session();
    localStorage.setItem(`ofrecord.shell.project:${ada.organization.id}:${ada.actor.id}`, "{");
    expect(recall(ada, "project")).toBeUndefined();
  });
});

describe("openGroups", () => {
  it("are the groups the reader left open, else the Project shown alone", () => {
    const ada = session();
    expect(openGroups(ada, [purchasing, finance], [purchasing, finance], "finance")).toEqual([
      finance,
    ]);
    remember(ada, "groups", { "1": true, "2": false });
    expect(openGroups(ada, [purchasing, finance], [purchasing, finance], "finance")).toEqual([
      purchasing,
    ]);
  });
});

describe("what this browser keeps for the reader", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("signing out forgets every kept key in both storages, and a brief's followed turn is kept per person", async () => {
    const ada = session();
    const who = `${ada.organization.id}:${ada.actor.id}`;
    // A brief being drafted names its turn; the tab keeps it under the reader's name.
    const queryClient = new QueryClient();
    queryClient.setQueryData(sessionOptions.queryKey, ada);
    const turn = new TextEncoder().encode('event: turn\ndata: {"turn_id":"t1"}\n\n');
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new ReadableStream({ start: (stream) => stream.enqueue(turn) }), {
            status: 200,
          }),
      ),
    );
    const brief = renderHook(
      () => useBriefStream({ project_id: "p1", case_id: "c1" }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    await act(async () => {
      void brief.result.current.draft();
      await vi.waitFor(() => expect(sessionStorage.length).toBe(1));
    });
    expect(sessionStorage.key(0)?.startsWith(`ofrecord.brief.turn:${who}:`)).toBe(true);
    brief.unmount();

    sessionStorage.setItem(`ofrecord.assistant.turn:${who}:c1`, "{}");
    sessionStorage.setItem(`ofrecord.assistant.open:${who}`, '"c1"');
    localStorage.setItem(`ofrecord.newCase.last:${who}`, "{}");
    localStorage.setItem(`ofrecord.assistant.width:${who}`, "400");
    localStorage.setItem(`ofrecord.shell.folded:${who}`, "true");
    localStorage.setItem("ofrecord.theme", "dark");
    localStorage.setItem("another.app", "kept");
    forgetBrowser();
    expect(Object.keys(sessionStorage)).toEqual([]);
    expect(Object.keys(localStorage)).toEqual(["another.app"]);
  });
});
