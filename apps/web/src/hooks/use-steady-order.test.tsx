import { describe, expect, it } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { useSteadyOrder } from "./use-steady-order";

type Row = { id: string; group?: string };
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));
const ids = (list: Row[]) => list.map((row) => row.id);

describe("a list read again under the reader", () => {
  it("keeps a row the server moved where it was, and drops one gone", () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: Row[] }) => useSteadyOrder(list, "cases"),
      { list: rows("a", "b", "c", "d") },
    );
    rerender({ list: rows("c", "a", "b") });
    expect(ids(result.current)).toEqual(["a", "b", "c"]);
  });

  it("puts a new row before the next row already shown, and one at the end last", () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: Row[] }) => useSteadyOrder(list, "cases"),
      { list: rows("a", "b", "c") },
    );
    rerender({ list: rows("n", "a", "b", "c", "m") });
    expect(ids(result.current)).toEqual(["n", "a", "b", "c", "m"]);
  });

  it("takes the server's order for another list", () => {
    const { result, rerender } = renderHook(
      ({ list, key }: { list: Row[]; key: string }) => useSteadyOrder(list, key),
      { list: rows("a", "b"), key: "one" },
    );
    rerender({ list: rows("b", "a"), key: "two" });
    expect(ids(result.current)).toEqual(["b", "a"]);
  });

  it("keeps a row in its group when its group changes", () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: Row[] }) =>
        useSteadyOrder(list, "cases", { groupOf: (row) => row.group ?? "" }),
      {
        list: [
          { id: "a", group: "active" },
          { id: "b", group: "active" },
          { id: "c", group: "approved" },
        ],
      },
    );
    rerender({
      list: [
        { id: "b", group: "active" },
        { id: "a", group: "approved" },
        { id: "c", group: "approved" },
      ],
    });
    expect(ids(result.current)).toEqual(["b", "a", "c"]);
  });

  it("shows a row read on two pages once, where it was first read", () => {
    const { result } = renderHook(({ list }: { list: Row[] }) => useSteadyOrder(list, "cases"), {
      list: rows("a", "b", "a", "c"),
    });
    expect(ids(result.current)).toEqual(["a", "b", "c"]);
  });

  it("keeps the order shown while another list is read, then takes the server's", () => {
    const { result, rerender } = renderHook(
      ({ list, key, pending }: { list: Row[]; key: string; pending: boolean }) =>
        useSteadyOrder(list, key, { pending }),
      { list: rows("a", "b", "c"), key: "one", pending: false },
    );
    rerender({ list: rows("c", "a", "b"), key: "one", pending: false });
    expect(ids(result.current)).toEqual(["a", "b", "c"]);
    // The rows of the list shown before, while the other is read.
    rerender({ list: rows("c", "a", "b"), key: "two", pending: true });
    expect(ids(result.current)).toEqual(["a", "b", "c"]);
    rerender({ list: rows("b", "c"), key: "two", pending: false });
    expect(ids(result.current)).toEqual(["b", "c"]);
  });

  it("opens in the order it was left in when shown again in the same place", () => {
    const hook = ({ list, memory }: { list: Row[]; memory: string }) =>
      useSteadyOrder(list, "cases", { memory });
    const first = renderHook(hook, { list: rows("a", "b", "c"), memory: "cases@1" });
    first.rerender({ list: rows("c", "a", "b"), memory: "cases@1" });
    first.unmount();
    const back = renderHook(hook, { list: rows("c", "a", "b"), memory: "cases@1" });
    expect(ids(back.result.current)).toEqual(["a", "b", "c"]);
    const elsewhere = renderHook(hook, { list: rows("c", "a", "b"), memory: "cases@2" });
    expect(ids(elsewhere.result.current)).toEqual(["c", "a", "b"]);
  });
});
