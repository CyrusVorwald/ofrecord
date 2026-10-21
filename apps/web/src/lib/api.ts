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
import { doubtConnection } from "./online";

// Every call to the API, typed by its contract and addressed from the operation table (docs/client-architecture.md).

type Contract<N extends OperationName> = Extract<(typeof contracts)[number], { name: N }>;
export type Input<N extends OperationName> = InputOf<Contract<N>>;
export type Output<N extends OperationName> = OutputOf<Contract<N>>;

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

  constructor(status: number, body: Failure) {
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
  }
}

/** A failure the server or the network may not repeat: the server never reached, or its own fault. Never a refusal. */
export const isTransient = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 0 || error.status >= 500);

/** A read, or a write sent again with its key, is tried once more after a transient failure. */
export const retryTransient = (failures: number, error: Error) =>
  failures < 1 && isTransient(error);

export interface FetchOptions {
  idempotencyKey?: string;
  dryRun?: true;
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
    throw new ApiError(0, {
      error: {
        code: "network",
        message: "The server could not be reached. Check your connection and try again.",
        request_id: null,
      },
    });
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || body === null) {
    const failure = body as Partial<ApiErrorBody> | null;
    throw new ApiError(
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
    );
  }
  const { meta, ...output } = body;
  const syncId = (meta as { sync_id?: unknown } | undefined)?.sync_id;
  if (typeof syncId === "string") options.onSyncId?.(syncId);
  // The server parses every answer; development and tests check it again, and no contract ships.
  if (import.meta.env.DEV) {
    const { contracts } = await import("@ofrecord/schemas");
    contracts.find((c) => c.name === name)?.output.parse(output);
  }
  return output as Output<N>;
}
