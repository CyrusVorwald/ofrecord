import type {
  ApiErrorBody,
  CaseDetail,
  contracts,
  ErrorCode,
  HeldCheck,
  InputOf,
  Issue,
  OutputOf,
  Refusal,
  VerificationReport,
} from "@ofrecord/schemas";
import { API_VERSION_HEADER, newestApiVersion } from "@ofrecord/schemas/api-versions";
import { type OperationName, operations } from "@ofrecord/schemas/operations";
import { counted } from "./format";
import { doubtConnection } from "./online";

// Every call to the API, typed by its contract and addressed from the operation table (docs/client-architecture.md).

type Contract<N extends OperationName> = Extract<(typeof contracts)[number], { name: N }>;
export type Input<N extends OperationName> = InputOf<Contract<N>>;
export type Output<N extends OperationName> = OutputOf<Contract<N>>;
/** The operations whose contract is a soft write (`kind: "write"`), neither a read nor a command. */
export type WriteName = Extract<(typeof contracts)[number], { kind: "write" }>["name"];

/**
 * A read's input as its query string: a list as the key repeated, an object (the case query's
 * filter tree) as its JSON text, which the contract reads, anything else as its text.
 */
function queryOf(input: Record<string, unknown>): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      query.append(key, JSON.stringify(value));
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) query.append(key, String(item));
    }
  }
  return query;
}

/** A failure the client names itself: the server was never reached, or its answer was unreadable. */
type Failure = Omit<ApiErrorBody, "error"> & {
  error: Omit<ApiErrorBody["error"], "code"> & { code: ErrorCode | "network" | "unreadable" };
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: Failure["error"]["code"];
  readonly requestId: string | null;
  readonly issues: Issue[] | undefined;
  readonly refusal: Refusal | undefined;
  readonly current: CaseDetail | undefined;
  readonly changes: string[] | undefined;
  /** The findings that refused a process version, beside `blocking-findings`. */
  readonly report: VerificationReport | undefined;
  /** The Checks that hold a submit, beside `check-held` (A). */
  readonly checks: HeldCheck[] | undefined;
  /** Each record a batch refused whole, with why, beside `update-records`' refusal (R2-S2). */
  readonly refusedRecords: ApiErrorBody["refused_records"];
  /**
   * Beside the problems the browser found at the fields, what the server's dry run of the same
   * request refused that no field shows, a missing permission or an archived Project (owner, 24
   * October; `withServer` in `src/lib/form-check.ts`).
   */
  readonly also: ApiError | undefined;
  /** How long the server said to wait before the same request, in ms, from its `Retry-After`. */
  readonly retryAfterMs: number | undefined;

  constructor(
    status: number,
    body: Failure,
    also?: ApiError,
    options: { retryAfterMs?: number | undefined } = {},
  ) {
    super(body.error.message);
    this.name = "ApiError";
    this.status = status;
    this.code = body.error.code;
    this.requestId = body.error.request_id;
    this.issues = body.issues;
    this.refusal = body.refusal;
    this.current = body.current;
    this.changes = body.changes;
    this.report = body.report;
    this.checks = body.checks;
    this.refusedRecords = body.refused_records;
    this.also = also;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** How the browser checks one operation's request: its contract's input, and whether it writes. */
interface RequestCheck {
  kind: "read" | "write" | "command";
  /** Whether the server answers its dry run: a command's preview, or a write that takes one. */
  asks: boolean;
  check: (input: unknown) => { ok: true } | { ok: false; message: string; issues: Issue[] };
}

let checks: Promise<ReadonlyMap<string, RequestCheck>> | undefined;
/** The checks once loaded, read without waiting, so a check adds no step to a send. */
let ready: ReadonlyMap<string, RequestCheck> | undefined;

/**
 * Every operation's contract, as the server parses its input with, and the wording it answers in
 * (`@ofrecord/schemas/contract-issues`): loaded once, in a chunk of its own, never in a page's first
 * load (owner, 24 October; docs/client-architecture.md, Checking a form). The build leaves out the
 * text the contracts document themselves with (apps/web/schema-text.ts). A load that fails is
 * never kept, so the next asks again.
 */
export function loadChecks(): Promise<ReadonlyMap<string, RequestCheck>> {
  checks ??= Promise.all([
    import("@ofrecord/schemas/contracts/index"),
    import("@ofrecord/schemas/contract-issues"),
  ]).then(
    ([{ contracts }, { checkRequest }]) => {
      ready = new Map(
        contracts.map((c) => [
          c.name,
          {
            kind: c.kind,
            asks: c.kind === "command" || ("dryRun" in c && c.dryRun === true),
            check: (input: unknown) => checkRequest(c.input, input),
          },
        ]),
      );
      return ready;
    },
    (error: unknown) => {
      checks = undefined;
      throw error;
    },
  );
  return checks;
}

let values: Promise<typeof import("@ofrecord/schemas/value-checks")> | undefined;

/**
 * The checks of a value by its type and of a Form's values (`@ofrecord/schemas/value-checks`), as
 * the server stores them by, which a form that lays out a definition's fields checks its answers
 * with before sending: loaded with the contracts, never in a first load; a failed load not kept.
 */
export function loadValueChecks() {
  values ??= import("@ofrecord/schemas/value-checks").catch((error: unknown) => {
    values = undefined;
    throw error;
  });
  return values;
}

/**
 * `load`, tried again once when it fails, else nothing: a chunk that cannot load (offline, or a
 * deploy that renamed it under an open tab) never holds a send back, which the server checks in
 * full (owner, 24 October; review S2).
 */
async function orNothing<T>(load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch {
    return load().catch(() => undefined);
  }
}

/** The value checks, or nothing when they cannot load, so the form sends without them. */
export const valueChecksOrNothing = () => orNothing(loadValueChecks);

/** Loads the checks once the page is idle, so a form's first submit never waits for them. */
export function preloadChecks() {
  const load = () => {
    void loadChecks().catch(() => undefined);
    void loadValueChecks().catch(() => undefined);
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 2000 });
  else setTimeout(load, 200);
}

/** The server's answer to a request the browser refused, merged in as it arrives, by the refusal. */
const answers = new WeakMap<ApiError, ApiError>();
const listeners = new Set<() => void>();

/** Hears each merge of a server's answer into a refusal the browser made (`answerOf`). */
export function subscribeAnswers(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** A refusal as it stands: the browser's own, with what the server's dry run found merged in. */
export const answerOf = <E>(error: E): E =>
  error instanceof ApiError ? ((answers.get(error) as E | undefined) ?? error) : error;

const pathOf = (issue: Issue) => issue.path.join(".");

/**
 * The browser's refusal with the server's dry run of the same request merged in: every problem at
 * a field, the browser's first, then each the server alone named; a refusal no field shows, such as
 * a missing permission, beside them (`also`). The browser's stay: the server saw the same request.
 */
export function withServer(browser: ApiError, server: ApiError): ApiError {
  const known = new Set((browser.issues ?? []).map(pathOf));
  const issues = [
    ...(browser.issues ?? []),
    ...(server.issues ?? []).filter((i) => !known.has(pathOf(i))),
  ];
  const beyond = server.issues?.length || server.code === "network" ? undefined : server;
  return new ApiError(
    browser.status,
    {
      error: { code: browser.code, message: browser.message, request_id: server.requestId },
      issues,
    },
    beyond,
  );
}

/** A 400's message, as the server's names it: the one problem's, else how many there are. */
const fieldsSentence = (issues: readonly Issue[]) =>
  issues.length === 1 && issues[0]
    ? issues[0].message
    : `${counted(issues.length, "field")} need changes.`;

/** The body as it is sent: what JSON keeps of it, so the check reads what the server reads. */
const asSent = (input: unknown): unknown =>
  input === undefined ? {} : JSON.parse(JSON.stringify(input));

/** A request by its operation and body, as the dry runs that took it are kept. */
const keyOf = (name: string, input: unknown) => `${name} ${JSON.stringify(asSent(input))}`;

/**
 * Requests the browser refused and the server's dry run took: the browser read an older copy of a
 * definition (an attribute made optional, a new form version), so the next send of the same body
 * goes to the server unchecked, which checks it in full (review S1).
 */
const taken = new Set<string>();

/** What the form says once the server took what the browser refused. */
const tookIt = () =>
  new ApiError(400, {
    error: {
      code: "invalid",
      message: "This form has changed since the page opened. Send it again.",
      request_id: null,
    },
  });

/**
 * Refuses a request its contract refuses, or with `problems` the form's own check found, at once,
 * as the server would answer it (400, `invalid`, each problem at its path), and in the same moment
 * sends the same request as a dry run where the server takes one, whose problems only the server
 * can find (a permission, a taken name, the state it needs) merge into the refusal as they arrive
 * (`answerOf`), so every problem shows in one round. A request that passes is sent as it is:
 * nothing waits on the check, and when the checks cannot load, nothing is checked here.
 */
export async function refuseInvalid(
  name: string,
  input: unknown,
  problems: readonly Issue[] = [],
  checkOnly = false,
) {
  const loaded = ready ?? (await orNothing(loadChecks));
  if (loaded) refuse(loaded.get(name), name, input, problems, checkOnly);
}

/** `refuseInvalid` with the operation's check in hand: throws the refusal, or returns. */
function refuse(
  known: RequestCheck | undefined,
  name: string,
  input: unknown,
  problems: readonly Issue[] = [],
  checkOnly = false,
) {
  if (taken.has(keyOf(name, input))) return;
  const checked = known?.check(asSent(input));
  const contract = checked && !checked.ok ? checked.issues : [];
  const at = new Set(contract.map(pathOf));
  const issues = [...contract, ...problems.filter((i) => !at.has(pathOf(i)))];
  if (!issues.length) return;
  const refused = new ApiError(400, {
    error: {
      code: "invalid",
      message: checked && !checked.ok ? checked.message : fieldsSentence(issues),
      request_id: null,
    },
    issues,
  });
  if (known?.asks && !checkOnly) void askServer(name, input, refused);
  throw refused;
}

/**
 * A write the contract refuses is refused before it is sent, the server asked in the same moment
 * for what only it can find (owner, 24 October); a read, a dry run, or a request its caller
 * checked already goes as it is, and so does a send as the page unloads before the checks load.
 */
function checkedFirst(
  name: string,
  method: string,
  input: unknown,
  options: FetchOptions,
): Promise<void> | undefined {
  if (method === "GET" || options.dryRun || options.unchecked) return undefined;
  if (!ready && options.keepalive) return undefined;
  if (!ready) return refuseInvalid(name, input, options.problems, options.checkOnly);
  refuse(ready.get(name), name, input, options.problems, options.checkOnly);
  return undefined;
}

/**
 * The server's dry run of a request the browser refused, merged into that refusal; when the server
 * takes it, the browser's refusal was of an older copy, so the next send goes unchecked.
 */
async function askServer(name: string, input: unknown, refused: ApiError) {
  let answer: ApiError;
  try {
    await apiFetch(name as OperationName, input as never, { dryRun: true });
    taken.add(keyOf(name, input));
    if (import.meta.env.DEV) console.warn(`The browser refused ${name}, which the server took.`);
    answer = tookIt();
  } catch (error) {
    if (!(error instanceof ApiError) || error.code === "network") return;
    answer = withServer(refused, error);
  }
  answers.set(refused, answer);
  for (const listener of listeners) listener();
}

/** The server parses every answer; development and tests check it again by its contract. */
async function checkedInDevelopment(name: string, output: unknown) {
  if (!import.meta.env.DEV) return;
  const { contracts } = await import("@ofrecord/schemas");
  contracts.find((c) => c.name === name)?.output.parse(output);
}

/**
 * A failure the server or the network may not repeat: the server never reached, its own fault, or
 * a limit per person (429), which passes once its wait is over. Never a refusal. The server stores
 * none of them under the request's key, so the same request goes again under it.
 */
export const isTransient = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

/** The longest wait worth trying again in place, the Teams adapter's and `waitOnce`'s rule. */
const SHORT_WAIT_MS = 5000;

/**
 * Whether trying the same request again soon can help: a transient failure whose wait, if the
 * server named one, is 5 s or less. A limit's 429 names when it passes, so one without a wait is
 * not tried in place. Past that the server's sentence says when to try again.
 */
export const worthTryingSoon = (error: unknown): error is ApiError =>
  isTransient(error) &&
  (error.retryAfterMs === undefined ? error.status !== 429 : error.retryAfterMs <= SHORT_WAIT_MS);

/** A read, or a write sent again with its key, is tried once more after a transient failure with a short wait. */
export const retryTransient = (failures: number, error: Error) =>
  failures < 1 && worthTryingSoon(error);

/** The wait before that one more try: the server's `Retry-After` when it named one, else TanStack's own. */
export const retryDelay = (failures: number, error: Error) =>
  error instanceof ApiError && error.retryAfterMs !== undefined
    ? error.retryAfterMs
    : Math.min(1000 * 2 ** failures, 30_000);

/**
 * The streamed requests, the one part of the API outside the operation table: a question asked of
 * the assistant, a turn's stream to come back to, a turn's stop, and a case's brief
 * (docs/api-surface.md, The assistant). Each goes through `apiStream`.
 */
export const streams = {
  ask: () => "/conversations/ask/stream",
  turn: (turnId: string) => `/conversations/turns/${turnId}/stream`,
  stop: (turnId: string) => `/conversations/turns/${turnId}/stop`,
  brief: (projectId: string, caseId: string) =>
    `/projects/${projectId}/cases/${caseId}/briefs/stream`,
};

/**
 * One streamed request, as `apiFetch` sends an operation (web A-7): under `/api/v1` with the
 * newest API version, a body as JSON with its content type, and a request that never reached the
 * server doubts the connection (src/lib/online.ts) and throws the network refusal, unless the
 * caller aborted it. A success answers the response, whose body the caller reads; any other answer
 * throws the API's refusal, an answer it cannot read as `unreadable`.
 */
export async function apiStream(
  path: string,
  init: { body?: object; lastEventId?: number; signal?: AbortSignal } = {},
): Promise<Response> {
  const headers: Record<string, string> = { [API_VERSION_HEADER]: newestApiVersion };
  if (init.body) headers["content-type"] = "application/json";
  if (init.lastEventId !== undefined) headers["last-event-id"] = String(init.lastEventId);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: init.body ? "POST" : "GET",
      headers,
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    doubtConnection();
    throw unreached();
  }
  if (response.ok && response.body) return response;
  throw refusalIn(response, await response.json().catch(() => null));
}

/**
 * The wait a `Retry-After` names, in ms: the server sends whole seconds (RFC 9110, 10.2.3), and
 * anything else, a date among them, is read as no wait.
 */
const retryAfterOf = (response: Response) => {
  const value = response.headers.get("retry-after")?.trim();
  return value && /^\d+$/.test(value) ? Number(value) * 1000 : undefined;
};

/** The refusal `response` answered with `body`, or `unreadable` for a body that is none. */
const refusalIn = (response: Response, body: unknown) => {
  const failure = body as Partial<ApiErrorBody> | null;
  return new ApiError(
    response.status,
    typeof failure?.error?.message === "string"
      ? (failure as ApiErrorBody)
      : {
          error: {
            code: "unreadable",
            message: "The server sent an answer the app could not read.",
            request_id: response.headers.get("x-request-id"),
          },
        },
    undefined,
    { retryAfterMs: retryAfterOf(response) },
  );
};

/** The refusal of a request that never reached the server. */
const unreached = () =>
  new ApiError(0, {
    error: {
      code: "network",
      message: "The server could not be reached. Check your connection and try again.",
      request_id: null,
    },
  });

export interface FetchOptions {
  idempotencyKey?: string;
  dryRun?: true;
  /**
   * Further problems the form found in what it sends, by its own definition's check (an intake
   * form's values), which `apiFetch` refuses with beside its contract's, before anything is sent.
   */
  problems?: readonly Issue[];
  /** Sent as it is, unchecked in the browser: the caller checked it already. */
  unchecked?: true;
  /**
   * The request is itself a check, as `check-process` is: refused in the browser, nothing more is
   * asked of the server, whose dry run would answer the same.
   */
  checkOnly?: true;
  signal?: AbortSignal;
  /** Sent even as the page unloads, as a held write is (`useHeldWrite`). */
  keepalive?: true;
  /**
   * Told the change-feed position the answer reflects, its `meta.sync_id` (ADR 0011), which the
   * client store reads a row at and a write settles on.
   */
  onSyncId?: (syncId: string) => void;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export async function apiFetch<N extends OperationName>(
  name: N,
  input: Input<N>,
  options: FetchOptions = {},
): Promise<Output<N>> {
  if (typeof window === "undefined") throw new Error("The API is called from the browser only.");
  const { method, path: template, pathFields } = operations[name];
  // Checked without a step of its own once the checks are loaded, so a send as the page unloads
  // still leaves before it goes.
  const checking = checkedFirst(name, method, input, options);
  if (checking !== undefined) await checking;
  const rest: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  let path: string = template;
  for (const field of pathFields) {
    path = path.replace(`{${field}}`, encodeURIComponent(String(rest[field])));
    delete rest[field];
  }
  const query = method === "GET" ? queryOf(rest) : new URLSearchParams();
  if (options.dryRun) query.set("dry_run", "true");
  // The web app ships with its server, so it asks for the server's newest API version (ADR 0015).
  const headers: Record<string, string> = { [API_VERSION_HEADER]: newestApiVersion };
  // A write without a content type is read as a form post from another site and refused.
  if (method !== "GET") headers["content-type"] = "application/json";
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`/api/v1${path}${query.size ? `?${query}` : ""}`, {
      method,
      headers,
      ...(method === "GET" ? {} : { body: JSON.stringify(rest) }),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    // The server was not reached: the app asks whether it can be (src/lib/online.ts).
    doubtConnection();
    throw unreached();
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || body === null) throw refusalIn(response, body);
  const { meta, ...output } = body;
  const syncId = (meta as { sync_id?: unknown } | undefined)?.sync_id;
  if (typeof syncId === "string") options.onSyncId?.(syncId);
  await checkedInDevelopment(name, output);
  return output as Output<N>;
}
