import type { ApiVersion } from "./api-versions.ts";
import { eventTypes } from "./events.ts";

/**
 * Change modules (ADR 0015, section 2): each a breaking change dated with the API version it
 * arrived in, and the conversion that serves a caller pinned to an earlier one the shape it knew.
 * Plain data and pure functions, no zod, so the registry, the router, and the breaking-change check
 * read one list. A module needs no side effect and asks the engine nothing; an older request needs
 * no conversion forward until a module says so.
 */
export interface ChangeModule {
  /** The API version that made the change; a caller pinned earlier is served the shape before it. */
  date: ApiVersion;
  title: string;
  /** Why, for the changelog. */
  reason: string;
  /** The operations whose answers it converts. */
  operations: readonly string[];
  /** The current answer of `operation` back to the shape before `date`. */
  back: (operation: string, body: Record<string, unknown>) => Record<string, unknown>;
  /** A request in the shape before `date`, made into the current one, where the request changed. */
  forward?: (operation: string, input: Record<string, unknown>) => Record<string, unknown>;
}

type Rows = { id?: unknown; group_key?: unknown; model?: unknown }[];

const isReminders = (key: unknown) => typeof key === "string" && key.startsWith("reminders:");

/** `list` less the rows `drop` names; the answer itself where it holds no such list. */
const without = (list: unknown, drop: (row: Rows[number]) => boolean): Rows | undefined =>
  Array.isArray(list) ? (list as Rows).filter((row) => !drop(row)) : undefined;

/**
 * Wave 7, IW-2: a person's automatic reminders are one Inbox group, `reminders:<actor id>`, a key
 * no 2026-10-11 client knows (its `InboxGroupKey` is `case:` or `notice:`). Such a caller is not
 * shown the group: its rows and states are left out of the Inbox's reads and writes and the
 * change feed, and the count it keeps leaves it out too. The reminders still reach it by email,
 * and every ask they repeat is in its list of assignments.
 */
const remindersGroup: ChangeModule = {
  date: "2026-10-21",
  title: "The automatic reminders are one Inbox group",
  reason:
    "Each automatic reminder repeats an ask My work lists, so the Inbox folds them into one row, keyed `reminders:<actor id>`; a caller pinned to 2026-10-11 is not shown that row.",
  operations: [
    "list-inbox",
    "get-sync-delta",
    "mark-inbox-read",
    "mark-inbox-unread",
    "mark-all-inbox-read",
    "mark-inbox-done",
    "undo-inbox-done",
    "mark-read-inbox-done",
    "snooze-inbox",
    "unsnooze-inbox",
  ],
  back(operation, body) {
    if (operation === "list-inbox") {
      const items = without(body.items, (row) => isReminders(row.id));
      if (!items) return body;
      const dropped = (body.items as Rows).length - items.length;
      const total = typeof body.total === "number" ? body.total - dropped : body.total;
      return { ...body, items, total };
    }
    if (operation === "get-sync-delta") {
      const ours = (row: Rows[number]) => row.model === "inbox" && isReminders(row.id);
      return {
        ...body,
        ...(Array.isArray(body.rows) ? { rows: without(body.rows, ours) } : {}),
        ...(Array.isArray(body.tombstones) ? { tombstones: without(body.tombstones, ours) } : {}),
      };
    }
    const groups = without(body.groups, (row) => isReminders(row.group_key));
    return groups ? { ...body, groups } : body;
  },
};

/** The events a webhook may ask for: every event but the four that are their owners' alone. */
const webhookEvents = eventTypes.filter(
  (t) => !["draft.changed", "meeting.changed", "transcript.changed", "context.changed"].includes(t),
);

/**
 * Wave 7, slice C: a webhook's `events`, when given, names at least one event, since an empty list
 * read as every event, the opposite of a person who chose none. A caller pinned to 2026-10-11 keeps
 * its meaning: an empty list on create is left out (every event), and on update names every event
 * a webhook may ask for today.
 */
const chosenEvents: ChangeModule = {
  date: "2026-10-21",
  title: "A webhook's chosen events name at least one",
  reason:
    "`events: []` read as every event; `events` now names at least one, and leaving it out sends every event. A caller pinned to 2026-10-11 sending an empty list is served as before.",
  operations: ["create-webhook", "update-webhook"],
  back: (_operation, body) => body,
  forward(operation, input) {
    if (!Array.isArray(input.events) || input.events.length > 0) return input;
    const { events: _, ...rest } = input;
    return operation === "update-webhook" ? { ...rest, events: [...webhookEvents] } : rest;
  },
};

/** The key an optional document waits under for a 2026-10-11 caller, beside the documents it reads. */
const KEPT = "optional_documents";

type Doc = { min?: unknown };

/** `value` with each requirement's parts rewritten by `requires`, at any depth. */
function eachRequires(
  value: unknown,
  requires: (r: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  if (Array.isArray(value)) return value.map((v) => eachRequires(v, requires));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = eachRequires(inner, requires);
  return isRequires(value) ? requires(out) : out;
}

/**
 * `value` with every document a requirement takes optionally (`min: 0`) moved out of `documents`,
 * which a 2026-10-11 client reads as required, into `optional_documents` beside them, which it
 * keeps as it read them, so a save it sends back brings them forward again.
 */
const withoutOptionalDocuments = (value: unknown) =>
  eachRequires(value, (r) => {
    const documents = r.documents as Doc[];
    const optional = documents.filter((d) => d.min === 0);
    return optional.length
      ? { ...r, documents: documents.filter((d) => d.min !== 0), [KEPT]: optional }
      : r;
  });

/** `value` with each requirement's `optional_documents` back among its documents, `min: 0`. */
const withOptionalDocuments = (value: unknown) =>
  eachRequires(value, (r) => {
    const { [KEPT]: kept, ...rest } = r;
    if (!Array.isArray(kept)) return r;
    return {
      ...rest,
      documents: [...(r.documents as Doc[]), ...kept.map((d: Doc) => ({ ...d, min: 0 }))],
    };
  });
const isRequires = (value: object): value is Record<string, unknown> =>
  Array.isArray((value as { documents?: unknown }).documents) &&
  ((value as { documents: unknown[] }).documents as unknown[]).every(
    (d) => !!d && typeof d === "object" && "type" in d,
  );

/**
 * Wave 7, core-loop slice 2: a requirement may take a document optionally (`min: 0`), as the
 * purchase request takes a justification only if one is added (owner, 22 October). A 2026-10-11
 * client reads every document listed as required (its `min` is at least 1), so such a caller is
 * served each optional document under `optional_documents` beside the documents, and a definition
 * it sends back has them brought forward again, so a read and a save lose nothing.
 */
const optionalDocuments: ChangeModule = {
  date: "2026-10-21",
  title: "A requirement may take a document optionally",
  reason:
    "A document a requirement takes with `min: 0` is asked only if one is added; a caller pinned to 2026-10-11 reads every listed document as required, so it is served them under `optional_documents` beside the documents, which a save it sends back brings forward again.",
  operations: [
    "get-process",
    "get-process-version",
    "list-process-versions",
    "save-process-version",
    "enable-template",
    "get-case-history",
    "get-sync-delta",
    "check-process",
    "try-process",
  ],
  back: (_operation, body) => withoutOptionalDocuments(body) as Record<string, unknown>,
  // A definition read at 2026-10-11 and sent back keeps its optional documents (review S7).
  forward: (_operation, input) => withOptionalDocuments(input) as Record<string, unknown>,
};

/**
 * Where a request converted from 2026-10-11 says its email and phone values are judged as that
 * version judged them. A symbol, so no JSON body can carry it: only this conversion sets it, and the
 * registry reads it before the contract does (records-lists review S1).
 */
export const CHECKED_AT_2026_10_11: unique symbol = Symbol.for(
  "ofrecord.values-checked-at-2026-10-11",
);

/**
 * Wave 7, records-lists 5.2: an email value must be an address and a phone value a number, from
 * API version 2026-10-21. A caller pinned to 2026-10-11 could store any text there; its requests
 * keep that, so nothing it sent before is refused now. The answer is unchanged.
 */
const contactValuesChecked: ChangeModule = {
  date: "2026-10-21",
  title: "Email and phone values are checked",
  reason:
    "An email value is an address and a phone value a number, judged on every write; a caller pinned to 2026-10-11 stores any text there, as before.",
  operations: [
    "create-record",
    "update-record",
    "set-fact",
    "start-case",
    "submit-form",
    "try-process",
  ],
  back: (_operation, body) => body,
  forward: (_operation, input) => ({ ...input, [CHECKED_AT_2026_10_11]: true }),
};

/** Every change module, oldest first. */
export const changeModules: readonly ChangeModule[] = [
  remindersGroup,
  chosenEvents,
  optionalDocuments,
  contactValuesChecked,
];

/**
 * A request from a caller pinned to `version` in the current shape: every module dated after that
 * version converts it forward, the oldest first.
 */
export function requestAt(
  operation: string,
  input: Record<string, unknown>,
  version: string,
  modules: readonly ChangeModule[] = changeModules,
): Record<string, unknown> {
  return modules
    .filter((m) => m.date > version && m.operations.includes(operation) && m.forward)
    .reduce(
      (request, m) => (m.forward as NonNullable<ChangeModule["forward"]>)(operation, request),
      input,
    );
}

/**
 * `operation`'s answer as a caller pinned to `version` knows it: every module dated after that
 * version converts it back, the newest first.
 */
export function answerAt(
  operation: string,
  body: Record<string, unknown>,
  version: string,
  modules: readonly ChangeModule[] = changeModules,
): Record<string, unknown> {
  return [...modules]
    .reverse()
    .filter((m) => m.date > version && m.operations.includes(operation))
    .reduce((answer, m) => m.back(operation, answer), body);
}
