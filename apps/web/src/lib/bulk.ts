import type { QueryClient } from "@tanstack/react-query";
import { counted, grouped } from "@/lib/format";
import { ApiError, type Input, type Output, type WriteName } from "./api";
import {
  type Answered,
  type Body,
  commandInput,
  commandRequest,
  type Result,
  readAfter,
  sendCommand,
} from "./command";
import { copiedWords, copyText } from "./copy-link";
import { uuidv7 } from "./ids";
import type { Key } from "./keys";
import { say } from "./toasts";
import { applyEdit, type StoreEdit, sendWrite } from "./writes";

// Acting on many rows at once (docs/client/lists.md, Selection and bulk actions): one
// request per row, a few at a time, each with its own idempotency key, as Linear's and Gmail's
// bulk actions are per item; then the lists and counts read again once for all of them.

/** How many rows a bulk soft write or claim sends at once. */
const SOFT_LIMIT = 4;
/** How many decisions a bulk decide sends at once. */
const DECIDE_LIMIT = 3;

/**
 * Runs `run` on every item, `limit` at a time, starting them in order; each settles on its own,
 * so one refused stops none of the others. The results are in the items' order.
 */
export async function eachLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: "fulfilled", value: await run(items[index] as T, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** A row a bulk action could not change, by its case's number, and why. */
export interface Skipped {
  id: string;
  caseNumber: number;
  reason: string;
}

/** Why a row was refused, in a sentence that names its case. */
const refusedSentence = (caseNumber: number, error: unknown) => {
  const message = error instanceof Error ? error.message : "It could not be changed.";
  return `Case ${caseNumber}: ${message}`;
};

const cases = (n: number) => counted(n, "case");
/** How many reasons a toast lists before it counts the rest. */
const LISTED = 2;

/**
 * What a bulk action says once done: "Assigned 7 cases to you." and, for the rows it could not
 * change, "1 could not be assigned to you: Case 12 is not in a pool you may take from."
 */
export function bulkSentence(
  verbs: { done: string; after?: string; failed: string },
  changed: number,
  skipped: readonly Skipped[],
): string {
  const done = changed > 0 ? `${verbs.done} ${cases(changed)}${verbs.after ?? ""}.` : "";
  if (skipped.length === 0) return done;
  const reasons = skipped.slice(0, LISTED).map((s) => s.reason);
  const more = skipped.length - LISTED;
  const rest = more > 0 ? ` And ${more} more.` : "";
  const failed = `${skipped.length} could not be ${verbs.failed}: ${reasons.join(" ")}${rest}`;
  return [done, failed].filter(Boolean).join(" ");
}

/** What a bulk action sent for one row: the server's answer, or why it was refused. */
export type Each<T, O> = { row: T; ok: true; output: O } | { row: T; ok: false; error: unknown };

/** What one row's settled send was, as a bulk action keeps it. */
const eachOf = <T, O>(row: T, result: PromiseSettledResult<O>): Each<T, O> =>
  result.status === "fulfilled"
    ? { row, ok: true, output: result.value }
    : { row, ok: false, error: result.reason };

/**
 * Sends one command for every row, `limit` at a time, each with its own idempotency key, each by
 * the path a single command takes (`sendCommand`).
 */
export async function sendEach<T, N extends "claim-assignment" | "decide" | "remind">(
  queryClient: QueryClient,
  rows: readonly T[],
  command: N,
  inputOf: (row: T) => Input<N>,
  limit = SOFT_LIMIT,
): Promise<Each<T, Answered>[]> {
  const settled = await eachLimited(rows, limit, (row) => {
    const input = inputOf(row);
    return sendCommand(
      queryClient,
      commandRequest(command, input, uuidv7()),
      (input as { case_id?: string }).case_id,
    );
  });
  return settled.map((result, index) => eachOf(rows[index] as T, result));
}

/**
 * Sends one soft write for every row, a few at a time, each with its own idempotency key, each by
 * the path a single soft write takes (`sendWrite`), then reads `invalidates` again once. With
 * `store`, each row's change is painted in the client store as the call begins, before any answer
 * (FB-1, RL-2): a refused row's is rolled back at its answer, and the rest stand once the lists
 * are read again, so nothing flickers back while its own change is on its way. With `scopeOf`, each
 * row's write waits in that row's scope (`scopes` in writes.ts), behind the single writes to it.
 */
export async function writeEach<T, N extends WriteName>(
  queryClient: QueryClient,
  rows: readonly T[],
  operation: N,
  inputOf: (row: T) => Input<N>,
  invalidates: readonly Key[] = [],
  options: { store?: StoreEdit<Input<N>>; scopeOf?: (row: T) => string } = {},
): Promise<Each<T, Output<N>>[]> {
  const { store, scopeOf } = options;
  const painted = store ? rows.map((row) => applyEdit(queryClient, store, inputOf(row))) : [];
  const settled = await eachLimited(rows, SOFT_LIMIT, async (row, index) => {
    try {
      return await sendWrite(queryClient, operation, inputOf(row), {
        invalidates: [],
        ...(scopeOf ? { scope: scopeOf(row) } : {}),
      });
    } catch (error) {
      painted[index]?.settle?.reject(error);
      throw error;
    }
  });
  await Promise.all(invalidates.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") painted[index]?.settle?.resolve();
  });
  return settled.map((result, index) => eachOf(rows[index] as T, result));
}

/** Once every row has answered, what their commands read again, once for the lot (`readAfter`). */
export const settleEach = (queryClient: QueryClient, sent: readonly Each<unknown, Answered>[]) =>
  readAfter(
    queryClient,
    sent.flatMap((s) => (s.ok ? [s.output] : [])),
  );

/**
 * Where one decision of a bulk decide stands: waiting its turn, sending, answered and waiting for
 * its own change to reach the store, done with the server's answer, or refused with the server's
 * sentence and, on a conflict, what changed underneath.
 */
export type DecideStatus =
  | { state: "waiting" | "sending" | "sent" }
  | { state: "done"; result: Result }
  | { state: "refused"; message: string; changes: string[]; conflict: boolean };

/** One decision of a bulk decide: the row it is for, the case, its body, and the version shown. */
export interface DecideItem {
  id: string;
  projectId: string;
  caseId: string;
  body: Body<"decide">;
  /** The case's version as the reader saw it, which the decision is sent against. */
  version: number;
}

const refusalOf = (error: unknown): DecideStatus => ({
  state: "refused",
  message: error instanceof Error ? error.message : "It could not be sent.",
  changes: error instanceof ApiError ? (error.changes ?? []) : [],
  conflict: error instanceof ApiError && error.code === "conflict",
});

/**
 * Sends N separate decisions (product principle 4): each its own `decide`, with its own key and the
 * version the reader saw, `limit` at a time, never retried past a refusal, a conflict included.
 * `onStatus` hears each step as it happens, and a decision is done once the store holds its own
 * change. The lists and counts are read again once, after the last.
 */
export async function sendDecisions(
  queryClient: QueryClient,
  items: readonly DecideItem[],
  onStatus: (id: string, status: DecideStatus) => void,
  limit = DECIDE_LIMIT,
): Promise<Map<string, DecideStatus>> {
  const final = new Map<string, DecideStatus>();
  const tell = (id: string, status: DecideStatus) => {
    final.set(id, status);
    onStatus(id, status);
  };
  for (const item of items) tell(item.id, { state: "waiting" });
  const sent: Answered[] = [];
  await eachLimited(items, limit, async (item) => {
    tell(item.id, { state: "sending" });
    try {
      const { result, echoed } = await sendCommand(
        queryClient,
        commandRequest("decide", commandInput("decide", item.body, item), uuidv7()),
        item.caseId,
      );
      tell(item.id, { state: "sent" });
      const done = echoed.then((arrived) => {
        tell(item.id, { state: "done", result });
        return arrived;
      });
      sent.push({ result, echoed: done });
    } catch (error) {
      tell(item.id, refusalOf(error));
    }
  });
  await readAfter(queryClient, sent);
  return final;
}

/** The rows an action applies to, and those it leaves, each with why. */
export interface Sorted<T> {
  ok: T[];
  skipped: Skipped[];
}

/** Sorts `rows` by whether an action applies: `reasonOf` says why not, or nothing when it does. */
export function sortRows<T extends { id: string }>(
  rows: readonly T[],
  numberOf: (row: T) => number,
  reasonOf: (row: T) => string | undefined,
): Sorted<T> {
  const ok: T[] = [];
  const skipped: Skipped[] = [];
  for (const row of rows) {
    const reason = reasonOf(row);
    if (reason === undefined) ok.push(row);
    else skipped.push({ id: row.id, caseNumber: numberOf(row), reason });
  }
  return { ok, skipped };
}

/** Cases by number, together: "Case 35", "Cases 35 and 38", "Cases 33, 35, 38 and 2 more". */
export function caseNumbers(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  if (sorted.length === 1) return `Case ${sorted[0]}`;
  const named = sorted.slice(0, 3);
  const more = sorted.length - named.length;
  const last = more > 0 ? `${more} more` : String(named.pop());
  return `Cases ${named.join(", ")} and ${last}`;
}

/**
 * How an act names the rows it leaves, all at once, in the reader's words: `some` given them by
 * number ("You already follow Cases 35 and 38."), `all` given how many ("You already follow all 3.").
 */
export interface Leaves {
  some: (cases: string) => string;
  all: (n: number) => string;
}

/**
 * Whether an action on the rows selected is enabled, and what its control
 * says beyond its label: disabled with why when it applies to none; for how many when to some. With
 * `leaves`, the rows left are named together (RL-14), else by the first one's reason.
 */
export function availability(sorted: Sorted<unknown>, total: number, leaves?: Leaves) {
  const first = sorted.skipped[0]?.reason;
  const applies = sorted.ok.length;
  if (applies === 0)
    return {
      enabled: false,
      disabledReason:
        total === 1 ? first : leaves ? leaves.all(total) : `None of these. ${first ?? ""}`.trim(),
    };
  if (sorted.skipped.length === 0) return { enabled: true };
  return {
    enabled: true,
    detail: leaves
      ? leaves.some(caseNumbers(sorted.skipped.map((s) => s.caseNumber)))
      : `${applies} of ${total}. ${first}`,
  };
}

/** An act's count as its label says it: "3 cases", or "1 of 3 cases" when it applies to some. */
export const ofTotal = (applies: number, total: number, noun: readonly [string, string]) =>
  `${applies > 0 && applies < total ? `${grouped(applies)} of ` : ""}${counted(total, noun[0], noun[1])}`;

/**
 * Sorts what a bulk action sent into the rows it changed and those the server refused, each with
 * the server's sentence by its case's number.
 */
export function answered<T extends { id: string }>(
  sent: readonly Each<T, unknown>[],
  numberOf: (row: T) => number,
): Sorted<T> {
  return {
    ok: sent.flatMap((s) => (s.ok ? [s.row] : [])),
    skipped: sent.flatMap((s) =>
      s.ok
        ? []
        : [
            {
              id: s.row.id,
              caseNumber: numberOf(s.row),
              reason: refusedSentence(numberOf(s.row), s.error),
            },
          ],
    ),
  };
}

/**
 * Says an Undo of a bulk act once its rows answered (K-2, one rule for every bulk act): with every
 * row put back it says nothing and answers true, so the toast says "Undone: ..."; with some refused,
 * "Undone for 2 of 3 cases." and why, and with all, only why, each answering false, so a partial
 * undo is never called undone. `of` is how many it tried to put back.
 */
export function sayUndone(back: Sorted<unknown>, of: number): boolean {
  if (back.skipped.length === 0) return true;
  const why = bulkSentence({ done: "", failed: "undone" }, 0, back.skipped);
  say(back.ok.length ? `Undone for ${back.ok.length} of ${cases(of)}. ${why}` : why);
  return false;
}

/** Copies the addresses of the rows selected, one a line, on this origin. */
export async function copyLinks(hrefs: string[]) {
  const links = hrefs.map((href) => new URL(href, window.location.origin).href);
  await copyText(
    links.join("\n"),
    links.length === 1 ? copiedWords() : `Copied the links to ${counted(links.length, "case")}.`,
    { refused: links.length === 1 ? undefined : "The links could not be copied." },
  );
}
