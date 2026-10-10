import { describe, expect, it } from "vitest";
import { assignmentRow, caseRow, comment, viewRow } from "@/testing/stories";
import type { Output } from "./api";
import { createStore } from "./store";

type Delta = Output<"get-sync-delta">;
const delta = (sync_id: string, more: Partial<Delta> = {}): Delta => ({
  events: [],
  rows: [],
  tombstones: [],
  sync_id,
  has_more: false,
  ...more,
});
const one = caseRow(1);
const two = caseRow(2);
const asRows = <T extends { id: string }>(...rows: T[]) =>
  rows.map((data) => ({ id: data.id, data }));

describe("createStore", () => {
  it("holds a read's rows, and takes the delta's newer content for each", () => {
    const store = createStore();
    store.put("list", "case", asRows(one, two), "10");
    const { changes, entrants } = store.apply(
      delta("12", { rows: [{ model: "case", id: one.id, data: { ...one, title: "Renamed" } }] }),
    );
    expect(store.get("case", one.id)?.data?.title).toBe("Renamed");
    expect(store.get("case", one.id)?.at).toBe("12");
    expect(changes).toEqual([
      { model: "case", id: one.id, before: one, after: { ...one, title: "Renamed" } },
    ]);
    expect(entrants).toEqual([]);
    expect(store.collections.case.get(one.id)?.data).toMatchObject({ title: "Renamed" });
  });

  it("holds a read's own row objects, so a list can tell a row changed since it was read", () => {
    const store = createStore();
    store.put("list", "case", asRows(one), "10");
    expect(store.collections.case.get(one.id)?.data).toBe(one);
  });

  it("never lets a slower read overwrite a row the store has newer", () => {
    const store = createStore();
    store.put("list", "case", asRows(one), "10");
    store.apply(
      delta("12", { rows: [{ model: "case", id: one.id, data: { ...one, version: 3 } }] }),
    );
    store.put("other", "case", asRows({ ...one, version: 2 }), "11");
    expect(store.get("case", one.id)?.data?.version).toBe(3);
    store.put("other", "case", asRows({ ...one, version: 4 }), "13");
    expect(store.get("case", one.id)?.data?.version).toBe(4);
  });

  it("answers a row no read holds as an entrant, which only the server can place", () => {
    const store = createStore();
    const { entrants, changes } = store.apply(
      delta("5", { rows: [{ model: "case", id: two.id, data: two }] }),
    );
    expect(entrants.map((row) => row.id)).toEqual([two.id]);
    expect(changes).toEqual([]);
    expect(store.get("case", two.id)).toBeUndefined();
  });

  it("empties a row on its tombstone, so every list hides it", () => {
    const store = createStore();
    store.put("list", "case", asRows(one), "10");
    const { changes } = store.apply(delta("11", { tombstones: [{ model: "case", id: one.id }] }));
    expect(store.get("case", one.id)?.data).toBeNull();
    expect(changes).toEqual([{ model: "case", id: one.id, before: one, after: null }]);
  });

  it("lets a row go once no read holds it", () => {
    const store = createStore();
    store.put("a", "case", asRows(one, two), "10");
    store.put("b", "case", asRows(two), "10");
    store.release("a");
    expect(store.get("case", one.id)).toBeUndefined();
    expect(store.get("case", two.id)).toBeDefined();
    store.release("b");
    expect(store.size()).toBe(0);
  });

  it("starts a list afresh on its first page and adds its later pages", () => {
    const store = createStore();
    store.put("list", "case", asRows(one), "10");
    store.put("list", "case", asRows(two), "10", { replace: false });
    expect(store.size()).toBe(2);
    store.put("list", "case", asRows(two), "11");
    expect(store.get("case", one.id)).toBeUndefined();
  });

  it("lets a comment the delta names join its subject's list while the list is held", () => {
    const store = createStore();
    const first = comment(1);
    store.put("comments", "comment", asRows(first), "10", { scope: `case:${first.case_id}` });
    const posted = comment(2);
    const elsewhere = comment(3, { case_id: "0190a000-0000-7000-8000-0000000c0999" });
    const { entrants } = store.apply(
      delta("11", {
        rows: [
          { model: "comment", id: posted.id, data: posted },
          { model: "comment", id: elsewhere.id, data: elsewhere },
        ],
      }),
    );
    expect(store.get("comment", posted.id)?.scope).toBe(`case:${first.case_id}`);
    expect(entrants.map((row) => row.id)).toEqual([elsewhere.id]);
    // The list holds it now, and lets it go with the rest.
    store.release("comments");
    expect(store.size()).toBe(0);
  });

  it("lets a View made elsewhere join its Project's Views", () => {
    const store = createStore();
    const mine = viewRow({ id: "0190a000-0000-7000-8000-0000000e0001", name: "Mine" });
    store.put("views", "view", asRows(mine), "10", { scope: `project:${mine.project_id}` });
    const made = viewRow({ id: "0190a000-0000-7000-8000-0000000e0002", name: "Made" });
    store.apply(delta("11", { rows: [{ model: "view", id: made.id, data: made }] }));
    expect(store.get("view", made.id)?.data?.name).toBe("Made");
  });

  it("gives My work's rows the unread count and title of their case's row", () => {
    const store = createStore();
    const waiting = assignmentRow(1);
    store.put("inbox", "assignment", asRows(waiting), "10");
    store.put("cases", "case", asRows(one), "10");
    store.apply(
      delta("11", {
        rows: [{ model: "case", id: one.id, data: { ...one, unread_comments: 2, title: "New" } }],
      }),
    );
    expect(store.get("assignment", waiting.id)?.data).toMatchObject({
      unread_comments: 2,
      case_title: "New",
    });
  });

  it("drops every row on clear", () => {
    const store = createStore();
    store.put("list", "case", asRows(one, two), "10");
    store.clear();
    expect(store.size()).toBe(0);
    expect(store.collections.case.size).toBe(0);
  });
});
