import type { QueryCondition, QueryFilter } from "@ofrecord/schemas/query";
import { describe, expect, it } from "vitest";
import { edits, type FilterNode, groupOf, mayNest, treeOfGroup } from "./filter-groups";

const a: QueryCondition = { field: "attribute:a", op: "more_than", value: 10 };
const b: QueryCondition = { field: "state", op: "any_of", value: ["active"] };
const c: QueryCondition = { field: "overdue", op: "is", value: true };

describe("the Advanced filter's groups", () => {
  it("read a tree as groups and write the same tree back, NOT as a group of none", () => {
    const trees: QueryFilter[] = [
      { and: [a, { or: [b, c] }] },
      { or: [a, b] },
      { not: { or: [a, b] } },
      { and: [a, { not: c }] },
    ];
    for (const tree of trees) expect(treeOfGroup(groupOf(tree))).toEqual(tree);
    expect(treeOfGroup(groupOf(a))).toEqual(a);
    expect(treeOfGroup(groupOf(undefined))).toBeUndefined();
    expect(groupOf({ not: c })).toMatchObject({ mode: "none", children: [{ condition: c }] });
  });

  it("move, duplicate, wrap, and remove a row within its group, and add to and switch a group", () => {
    let root = groupOf({ and: [a, b] });
    const [first, second] = root.children as [FilterNode, FilterNode];
    root = edits.move(root, second.id, -1);
    expect(treeOfGroup(root)).toEqual({ and: [b, a] });
    root = edits.move(root, second.id, -1);
    expect(treeOfGroup(root)).toEqual({ and: [b, a] });
    root = edits.duplicate(root, first.id);
    expect(treeOfGroup(root)).toEqual({ and: [b, a, a] });
    expect(new Set(root.children.map((r) => r.id)).size).toBe(3);
    root = edits.wrap(root, second.id);
    const wrapped = root.children[0] as Extract<FilterNode, { kind: "group" }>;
    root = edits.add(root, wrapped.id, { id: "new", kind: "condition", condition: c });
    root = edits.mode(root, wrapped.id, "or");
    expect(treeOfGroup(root)).toEqual({ and: [{ or: [b, c] }, a, a] });
    root = edits.remove(root, "new");
    root = edits.replace(root, first.id, { id: first.id, kind: "condition", condition: c });
    expect(treeOfGroup(root)).toEqual({ and: [b, c, a] });
  });

  it("nests a group only where its conditions stay within the query's depth", () => {
    expect([1, 2, 3].map(mayNest)).toEqual([true, true, false]);
  });
});
