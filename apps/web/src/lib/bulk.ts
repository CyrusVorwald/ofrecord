import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { ApiError, apiFetch, type Input } from "./api";
import { writeCaseDetail } from "./case";
import { type Body, type Result, retryInFlight } from "./command";
import { uuidv7 } from "./ids";
import { filters, keys } from "./keys";
import { replicaOf } from "./replica";
import { ECHO_MS, laterOrSame } from "./sync";
import { say } from "./toasts";

// Acting on many rows at once (docs/client-architecture.md, Selection and bulk actions): one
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

/** The newest change-feed position of `ids`, or undefined when none is known. */
export const newestOf = (ids: readonly (string | undefined)[]): string | undefined =>
  ids.reduce<string | undefined>(
    (newest, id) => (id === undefined || (newest && laterOrSame(newest, id)) ? newest : id),
    undefined,
  );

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

const cases = (n: number) => `${n} ${n === 1 ? "case" : "cases"}`;
/** How many reasons a toast lists before it counts the rest. */
const LISTED = 2;

/**
 * What a bulk action says once done: "Snoozed 7 cases." and, for the rows it could not change, "1
 * could not be snoozed: Case 12 is overdue, so it stays in your work."
 */
export function bulkSentence(
  verbs: { done: string; failed: string },
  changed: number,
  skipped: readonly Skipped[],
): string {
  const done = changed > 0 ? `${verbs.done} ${cases(changed)}.` : "";
  if (skipped.length === 0) return done;
  const reasons = skipped.slice(0, LISTED).map((s) => s.reason);
  const more = skipped.length - LISTED;
  const rest = more > 0 ? ` And ${more} more.` : "";
  const failed = `${skipped.length} could not be ${verbs.failed}: ${reasons.join(" ")}${rest}`;
  return [done, failed].filter(Boolean).join(" ");
}

/** What a bulk action sent for one row: its change-feed position, or why it was refused. */
export type Sent<T> =
  | { row: T; ok: true; syncId: string | undefined }
  | { row: T; ok: false; error: unknown };

/**
 * Sends `send` for every row, `limit` at a time, each with its own idempotency key; a request the
 * server still holds is asked again once, as a single command is.
 */
export async function sendEach<T>(
  rows: readonly T[],
  send: (
    row: T,
    options: { idempotencyKey: string; onSyncId: (id: string) => void },
  ) => Promise<unknown>,
  limit = SOFT_LIMIT,
): Promise<Sent<T>[]> {
  const settled = await eachLimited(rows, limit, async (row) => {
    let syncId: string | undefined;
    const options = { idempotencyKey: uuidv7(), onSyncId: (id: string) => (syncId = id) };
    await retryInFlight(() => send(row, options));
    return syncId;
  });
  return settled.map((result, index) => {
    const row = rows[index] as T;
    return result.status === "fulfilled"
      ? { row, ok: true, syncId: result.value }
      : { row, ok: false, error: result.reason };
  });
}

/**
 * Once every row has answered, waits for the newest change among them to reach the store (settle
 * on echo), then reads `invalidates` again, and `unechoed` too when it did not arrive in time: one
 * read for the lot, however many rows were sent.
 */
export async function settleAll(
  queryClient: QueryClient,
  syncIds: readonly (string | undefined)[],
  reads: { invalidates: QueryKey[]; unechoed?: QueryKey[] },
): Promise<void> {
  const newest = newestOf(syncIds);
  const echoed =
    newest !== undefined && (await replicaOf(queryClient).sync.settle(newest, ECHO_MS));
  const all = echoed ? reads.invalidates : [...reads.invalidates, ...(reads.unechoed ?? [])];
  await Promise.all(all.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/**
 * A command's confirmed answer, put where a single command puts it: the case in its cache entry
 * and the store at the answer's position, and the case's previews dropped. The wait for its own
 * change is asked for first, which holding the answer would otherwise make look arrived.
 */
async function holdAnswer(queryClient: QueryClient, result: Result, syncId: string | undefined) {
  const { sync, store } = replicaOf(queryClient);
  const echoed = syncId === undefined ? Promise.resolve(false) : sync.settle(syncId, ECHO_MS);
  queryClient.removeQueries({ queryKey: keys.casePreviews(result.case.id) });
  await writeCaseDetail(queryClient, result, syncId);
  if (syncId !== undefined) store.confirm(result, syncId);
  return echoed;
}

/** A command a bulk action sends for one row: the case it runs on and its body. */
interface CaseCommand<N extends "claim-assignment" | "decide"> {
  projectId: string;
  caseId: string;
  body: Body<N>;
  expectedVersion?: number | undefined;
}

/**
 * Sends one case command and holds its answer as a single command's is; resolves to whether its own
 * change reached the store in time. A refusal that carries the case as it now is puts that in the
 * cache, and a conflict drops the case's previews, so the next look is at the case as it stands.
 */
export async function sendCaseCommand<N extends "claim-assignment" | "decide">(
  queryClient: QueryClient,
  command: N,
  { projectId, caseId, body, expectedVersion }: CaseCommand<N>,
  options: { idempotencyKey: string; onSyncId?: (id: string) => void },
): Promise<{ result: Result; echoed: Promise<boolean> }> {
  let syncId: string | undefined;
  const input = {
    ...body,
    project_id: projectId,
    case_id: caseId,
    ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
  } as Input<N>;
  try {
    const result = (await retryInFlight(() =>
      apiFetch(command, input, {
        idempotencyKey: options.idempotencyKey,
        onSyncId: (id) => {
          syncId = id;
          options.onSyncId?.(id);
        },
      }),
    )) as Result;
    return { result, echoed: holdAnswer(queryClient, result, syncId) };
  } catch (error) {
    if (error instanceof ApiError && error.current)
      await writeCaseDetail(queryClient, error.current);
    if (error instanceof ApiError && error.code === "conflict")
      queryClient.removeQueries({ queryKey: keys.casePreviews(caseId) });
    throw error;
  }
}

/**
 * What every bulk case command reads again once all have answered: the lists only the server can
 * judge, when a change did not reach the store in time, and the counts and each case's own lists.
 */
async function readAfterCommands(
  queryClient: QueryClient,
  answered: readonly { projectId: string; caseId: string; echoed: boolean }[],
) {
  const projects = [...new Set(answered.map((a) => a.projectId))];
  const unechoed = answered.some((a) => !a.echoed);
  const reads: Promise<unknown>[] = [
    queryClient.invalidateQueries({ queryKey: keys.waitingCount() }),
    ...projects.map((project_id) =>
      queryClient.invalidateQueries({ queryKey: keys.lists("processes", { project_id }) }),
    ),
    ...answered.map((a) => queryClient.invalidateQueries(filters.caseLists(a.caseId))),
  ];
  if (unechoed) {
    reads.push(queryClient.invalidateQueries({ queryKey: keys.lists("assignments") }));
    for (const project_id of projects)
      reads.push(queryClient.invalidateQueries({ queryKey: keys.lists("cases", { project_id }) }));
  }
  await Promise.all(reads);
}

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
  expectedVersion: number | undefined;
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
  const settling: Promise<{ projectId: string; caseId: string; echoed: boolean }>[] = [];
  await eachLimited(items, limit, async (item) => {
    tell(item.id, { state: "sending" });
    try {
      const { result, echoed } = await sendCaseCommand(queryClient, "decide", item, {
        idempotencyKey: uuidv7(),
      });
      tell(item.id, { state: "sent" });
      settling.push(
        echoed.then((arrived) => {
          tell(item.id, { state: "done", result });
          return { projectId: item.projectId, caseId: item.caseId, echoed: arrived };
        }),
      );
    } catch (error) {
      tell(item.id, refusalOf(error));
    }
  });
  await readAfterCommands(queryClient, await Promise.all(settling));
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

/**
 * Whether an action on the rows selected is enabled, and what its control says beyond its label:
 * disabled with the first row's reason when it applies to none; for how many when to some.
 */
export function availability(sorted: Sorted<unknown>, total: number) {
  const first = sorted.skipped[0]?.reason;
  if (sorted.ok.length === 0)
    return {
      enabled: false,
      disabledReason: total === 1 ? first : `None of these. ${first ?? ""}`.trim(),
    };
  if (sorted.skipped.length === 0) return { enabled: true };
  return { enabled: true, detail: `${sorted.ok.length} of ${total}. ${first}` };
}

/**
 * Sorts what a bulk action sent into the rows it changed and those the server refused, each with
 * the server's sentence by its case's number.
 */
export function answered<T extends { id: string }>(
  sent: readonly Sent<T>[],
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

/** Copies the addresses of the rows selected, one a line, on this origin. */
export async function copyLinks(hrefs: string[]) {
  const links = hrefs.map((href) => new URL(href, window.location.origin).href);
  await navigator.clipboard.writeText(links.join("\n"));
  say(`Copied ${links.length} ${links.length === 1 ? "link" : "links"}.`);
}
