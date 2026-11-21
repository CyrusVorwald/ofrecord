import type { ErrorCode, Issue, Refusal } from "@ofrecord/schemas";
import { contractIssues, requestSummary } from "@ofrecord/schemas/contract-issues";
import type { z } from "zod";

export { plainParse, UNKNOWN_FIELD, unknownSummary } from "@ofrecord/schemas/contract-issues";

/**
 * How the service answers when it cannot do what was asked (docs/api-surface.md, Errors): the codes
 * of the one closed list the service answers with. Messages are plain language; the API maps
 * `status` to HTTP and adds the request id.
 */
type ServiceErrorCode = Extract<
  ErrorCode,
  | "not_found"
  | "invalid"
  | "not_permitted"
  | "refused"
  | "conflict"
  | "idempotency_mismatch"
  | "in_flight"
  | "too_many_requests"
  | "unavailable"
>;

const statuses: Record<ServiceErrorCode, number> = {
  not_found: 404,
  invalid: 400,
  not_permitted: 403,
  refused: 422,
  conflict: 409,
  idempotency_mismatch: 422,
  in_flight: 409,
  too_many_requests: 429,
  unavailable: 503,
};

type AfterRollback = (
  run: <T>(
    session: { organizationId: string; actorId: string },
    fn: (tx: import("./session/index.ts").Tx) => Promise<T>,
  ) => Promise<T>,
) => Promise<void>;

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly status: number;
  /** Extra fields the API adds beside `error`: `refusal`, `current`, `issues`. */
  readonly details: Record<string, unknown>;
  /** Work to do in a fresh transaction once this error has rolled the operation back: a refused command's audit row. */
  afterRollback?: AfterRollback;
  /** The stored answer of an earlier request with the same idempotency key. */
  replayed?: boolean;
  /**
   * How long to wait before the same request may go through, in ms, when the service knows it: a
   * limit's window, a busy database, a provider's own wait. Never in the body; the API sends it as
   * `Retry-After` in whole seconds, and a job waits it as a port's (jobs/retry.ts).
   */
  readonly retryAfterMs?: number;
  constructor(
    code: ServiceErrorCode,
    message: string,
    details: Record<string, unknown> = {},
    options: { retryAfterMs?: number | undefined } = {},
  ) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.status = statuses[code];
    this.details = details;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

/**
 * A limit per person (RFC 6585, section 4): 429, with the wait until the limit lets the caller
 * through when it is known. A limit on how many run at once knows none.
 */
export const tooManyRequests = (message: string, retryAfterMs?: number) =>
  new ServiceError("too_many_requests", message, {}, { retryAfterMs });

/**
 * OfRecord, or something it needs, cannot answer now: 503, with the wait only when it is known
 * (RFC 9110, 10.2.3), such as a provider's own `Retry-After`. A wait it does not know is not guessed.
 */
export const unavailable = (message: string, retryAfterMs?: number) =>
  new ServiceError("unavailable", message, {}, { retryAfterMs });

export const notFound = (what = "That was not found.") => new ServiceError("not_found", what);

/** A Case the caller cannot read, or that is not where they name it. */
export const caseNotFound = () => notFound("That case was not found.");
export const invalid = (message: string, issues?: readonly Issue[]) =>
  new ServiceError("invalid", message, issues === undefined ? {} : { issues });
/** A body the contract refuses: a 400 naming each problem as the contract's issues say it. */
export function invalidRequest(error: z.ZodError, schema?: z.ZodType) {
  const issues = contractIssues(error, schema);
  return invalid(requestSummary(issues), issues);
}

/** A 400 naming each field's problem; its message is the one problem's, else how many there are. */
export const invalidFields = (issues: readonly Issue[]) =>
  invalid(
    issues.length === 1 && issues[0] ? issues[0].message : `${issues.length} fields need changes.`,
    issues,
  );
export const notPermitted = (message = "You do not have permission to do that.") =>
  new ServiceError("not_permitted", message);
export const refused = (refusal: Refusal, details: Record<string, unknown> = {}) =>
  new ServiceError("refused", refusal.message, { ...details, refusal });
/**
 * A slug another row of its scope already has: 409 with the problem at `slug`, such as "Another
 * object in this project has the slug vendor." The scope is the Project's, or the Organization's
 * for none; `where` names it otherwise, and is empty for a scope that goes without saying.
 */
export function slugTaken(
  what: string,
  slug: string,
  projectId: string | null,
  where = projectId ? "in this project" : "in the organization",
) {
  const message = `Another ${what}${where ? ` ${where}` : ""} has the slug ${slug}.`;
  return new ServiceError("conflict", message, { issues: [{ path: ["slug"], message }] });
}
/** A client-minted id that another row already has (docs/client-architecture.md). */
export const idTaken = () => new ServiceError("conflict", "That id is already taken.");
/** The SQLSTATE a database error carries, on it or on its cause. */
export const databaseCode = (error: unknown): string | undefined =>
  (error as { cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
/** The Postgres routine that raised a database error, on it or on its cause. */
const databaseRoutine = (error: unknown): string | undefined =>
  (error as { cause?: { routine?: string } })?.cause?.routine ??
  (error as { routine?: string })?.routine;
/**
 * The database's own refusal of a write the session may not make (SQLSTATE 42501): a row policy's
 * new-row check (`ExecWithCheckOptions`), or a guard trigger that checks a permission and raises
 * (`exec_stmt_raise`; ADR 0008, section 1). Any other 42501, such as a missing table privilege
 * (`aclcheck_error`) or a setting the role may not set, is a fault of the code and stays one. Told
 * by the routine, never the message, which follows the server's language.
 */
export const refusedByDatabase = (error: unknown): boolean =>
  databaseCode(error) === "42501" &&
  ["ExecWithCheckOptions", "exec_stmt_raise"].includes(databaseRoutine(error) ?? "");
/** The constraint a database error names, on it or on its cause. */
export const databaseConstraint = (error: unknown): string | undefined =>
  (error as { cause?: { constraint?: string } })?.cause?.constraint ??
  (error as { constraint?: string })?.constraint;
/**
 * A wait the database pool cut short (`@ofrecord/db` `serverPoolLimits`): a lock held past the
 * lock limit (55P03), a statement past its limit (57014), a transaction idle past its limit
 * (25P03), or no client free within the wait; a deadlock Postgres broke by rolling this side back
 * (40P01), which the writers' one lock order should never make, a safety net that answers it as a
 * wait; or a session the server ended, by an administrator
 * or a failover (57P01) or a crash (57P02), before COMMIT was sent, so it rolled back. Answered 503
 * to try again, never a 500, since the same request a moment later usually goes through. A session
 * ended during COMMIT reaches here as `CommitOutcomeUnknown`, with no code, and stays a 500, since
 * it may have committed.
 */
export function busyDatabase(error: unknown): ServiceError | null {
  const code = databaseCode(error);
  const waited =
    code === "55P03" ||
    code === "57014" ||
    code === "25P03" ||
    code === "40P01" ||
    code === "57P01" ||
    code === "57P02" ||
    /timeout exceeded when trying to connect/i.test(String((error as Error | undefined)?.message));
  // A second, the longer of whileBusy's own waits: about when such a wait has passed.
  return waited ? unavailable("OfRecord is busy. Try again in a moment.", 1000) : null;
}
/** How long to wait before each try again of `whileBusy`: about a quarter, then one second. */
const BUSY_WAITS_MS = [250, 1000];

/**
 * Runs `fn`, trying it again when the database was busy (`unavailable`), up to twice, for a step
 * whose costly work is already done outside it, such as storing an answer a model took half a
 * minute to write (wave 6 fix phase, F3). Any other failure, and the last busy one, is thrown. A limit
 * (`too_many_requests`) is never tried again here: its wait is the caller's, and no limit is counted
 * inside such a step.
 */
export async function whileBusy<T>(fn: () => Promise<T>): Promise<T> {
  for (const wait of BUSY_WAITS_MS) {
    try {
      return await fn();
    } catch (error) {
      if (!isServiceError(error, "unavailable")) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return fn();
}
export const inFlight = () =>
  new ServiceError("in_flight", "This request is still being processed.");
export const isServiceError = (e: unknown, code?: ServiceErrorCode): e is ServiceError =>
  e instanceof ServiceError && (code === undefined || e.code === code);
/** The code of a refusal, or undefined for any other failure. */
export const refusalCode = (e: unknown): Refusal["code"] | undefined =>
  isServiceError(e, "refused") ? (e.details.refusal as Refusal).code : undefined;

/**
 * A failure's message as it is stored: without the NUL character, which `text` and `jsonb`
 * refuse, and cut to a length the audit log and the job row can hold.
 */
export function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll("\u0000", "").slice(0, 2000);
}
