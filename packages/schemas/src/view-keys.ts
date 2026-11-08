// A list's key, which a reader's own display and filter of it are kept by: a saved View's, a
// built-in list's, or all of an Object's Records. Built and read here alone, in plain code, so the
// browser, the service and the contract name one closed list of built-in lists.

import { LOWER_UUID } from "./uuid.ts";

/** An id inside a key, in lower case as the contract and the database hold it. */
const KEY_ID = new RegExp(`^${LOWER_UUID}$`);

/** The built-in lists every Project's case list has, by the name the web gives each. */
export const builtinViewIds = [
  "active",
  "mine",
  "started",
  "following",
  "overdue",
  "no-one",
  "delivery-failed",
  "all",
] as const;
export type BuiltinViewId = (typeof builtinViewIds)[number];

/** A list a key names: a saved View by id, a built-in list by name, or an Object's Records. */
export type ViewKey =
  | { kind: "view"; id: string }
  | { kind: "builtin"; id: BuiltinViewId }
  | { kind: "records"; id: string };

/** The key of a list: `view:<id>`, `builtin:<name>`, or `records:<object id>`. */
export const viewKeyOf = <K extends ViewKey["kind"]>(
  kind: K,
  id: Extract<ViewKey, { kind: K }>["id"],
): string => `${kind}:${id}`;

const isBuiltin = (id: string): id is BuiltinViewId =>
  (builtinViewIds as readonly string[]).includes(id);

/** The list a key names, or undefined for a key in none of the three forms. */
export function parseViewKey(key: string): ViewKey | undefined {
  const at = key.indexOf(":");
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  if (kind === "builtin") return isBuiltin(id) ? { kind, id } : undefined;
  if ((kind === "view" || kind === "records") && KEY_ID.test(id)) return { kind, id };
  return undefined;
}
