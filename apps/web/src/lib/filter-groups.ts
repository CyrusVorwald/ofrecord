import {
  allOf,
  isAnd,
  isCondition,
  isNot,
  isOr,
  QUERY_LIMITS,
  type QueryCondition,
  type QueryFilter,
} from "@ofrecord/schemas/query";

// The Advanced filter's model (docs/client-architecture.md, Advanced filter): the case query's
// tree as groups of rows, as Linear's and Attio's advanced filters show it, each group matching
// all, any, or none of its rows, a row a condition or a group of its own. Pure, so the editor and
// its tests share one reading of the tree.

/** The parts of a tree joined at its top, each a chip. */
export const partsOf = (tree: QueryFilter | undefined): QueryFilter[] =>
  tree === undefined ? [] : isAnd(tree) ? [...tree.and] : [tree];

/** The tree with its parts, none left as no tree. */
export const treeOfParts = (parts: QueryFilter[]): QueryFilter | undefined =>
  parts.length === 0 ? undefined : allOf(...parts);

/** How a group joins its rows: all of them (AND), any (OR), or none (NOT of OR). */
export type GroupMode = "and" | "or" | "none";

export type FilterNode =
  | { id: string; kind: "condition"; condition: QueryCondition }
  | { id: string; kind: "group"; mode: GroupMode; children: FilterNode[] };
export type GroupNode = Extract<FilterNode, { kind: "group" }>;

let made = 0;
/** A row's identity while it is edited; never sent. */
export const nodeId = () => `row-${++made}`;

const group = (mode: GroupMode, children: FilterNode[]): GroupNode => ({
  id: nodeId(),
  kind: "group",
  mode,
  children,
});

/** One part of a tree as a row: a condition, or a group of its own. */
const rowOf = (f: QueryFilter): FilterNode =>
  isCondition(f) ? { id: nodeId(), kind: "condition", condition: f } : groupOf(f);

/** A tree as a group: the top always a group, so it has rows to add to. */
export function groupOf(tree: QueryFilter | undefined): GroupNode {
  if (tree === undefined) return group("and", []);
  if (isAnd(tree)) return group("and", tree.and.map(rowOf));
  if (isOr(tree)) return group("or", tree.or.map(rowOf));
  if (isNot(tree))
    return group("none", isOr(tree.not) ? tree.not.or.map(rowOf) : [rowOf(tree.not)]);
  return group("and", [rowOf(tree)]);
}

/** A group's rows as the tree: none is no filter, one row stands alone, a group of none is NOT. */
export function treeOfGroup(node: FilterNode): QueryFilter | undefined {
  if (node.kind === "condition") return node.condition;
  const parts = node.children.map(treeOfGroup).filter((f): f is QueryFilter => f !== undefined);
  if (parts.length === 0) return undefined;
  if (node.mode === "none")
    return { not: parts.length === 1 ? (parts[0] as QueryFilter) : { or: parts } };
  if (parts.length === 1) return parts[0];
  return node.mode === "and" ? { and: parts } : { or: parts };
}

/** The tree with `fn` applied to the group holding row `id`, and the row's place in it. */
function inParent(
  root: GroupNode,
  id: string,
  fn: (g: GroupNode, i: number) => FilterNode[],
): GroupNode {
  const i = root.children.findIndex((c) => c.id === id);
  if (i !== -1) return { ...root, children: fn(root, i) };
  return {
    ...root,
    children: root.children.map((c) => (c.kind === "group" ? inParent(c, id, fn) : c)),
  };
}

/** A copy of a row with new identities, so a duplicate is edited apart from its original. */
const copied = (node: FilterNode): FilterNode =>
  node.kind === "condition"
    ? { ...node, id: nodeId() }
    : { ...node, id: nodeId(), children: node.children.map(copied) };

/** The edits a row takes, each answering the new tree. */
export const edits = {
  /** Replaces row `id` with `node`. */
  replace: (root: GroupNode, id: string, node: FilterNode): GroupNode =>
    root.id === id && node.kind === "group"
      ? node
      : inParent(root, id, (g, i) => g.children.map((c, j) => (j === i ? node : c))),
  remove: (root: GroupNode, id: string) =>
    inParent(root, id, (g, i) => g.children.filter((_, j) => j !== i)),
  /** Moves row `id` up (-1) or down (+1) within its group; at an end it stays. */
  move: (root: GroupNode, id: string, by: -1 | 1) =>
    inParent(root, id, (g, i) => {
      const to = i + by;
      if (to < 0 || to >= g.children.length) return g.children;
      const rows = [...g.children];
      [rows[i], rows[to]] = [rows[to] as FilterNode, rows[i] as FilterNode];
      return rows;
    }),
  duplicate: (root: GroupNode, id: string) =>
    inParent(root, id, (g, i) => [
      ...g.children.slice(0, i + 1),
      copied(g.children[i] as FilterNode),
      ...g.children.slice(i + 1),
    ]),
  /** Puts row `id` in a group of its own, matching all of it, where more rows can join it. */
  wrap: (root: GroupNode, id: string) =>
    inParent(root, id, (g, i) => g.children.map((c, j) => (j === i ? group("and", [c]) : c))),
  /** Adds `node` as the last row of group `id`. */
  add: (root: GroupNode, id: string, node: FilterNode): GroupNode =>
    root.id === id
      ? { ...root, children: [...root.children, node] }
      : {
          ...root,
          children: root.children.map((c) => (c.kind === "group" ? edits.add(c, id, node) : c)),
        },
  mode: (root: GroupNode, id: string, mode: GroupMode): GroupNode =>
    root.id === id
      ? { ...root, mode }
      : {
          ...root,
          children: root.children.map((c) => (c.kind === "group" ? edits.mode(c, id, mode) : c)),
        },
};

/**
 * Whether a group at `depth` (the top is 1) may hold a group: its rows' conditions must stay
 * within the case query's depth, a group of none counting a level for its NOT.
 */
export const mayNest = (depth: number) => depth + 2 <= QUERY_LIMITS.depth;
