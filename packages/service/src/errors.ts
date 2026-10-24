import type { ErrorCode, Issue, Refusal } from "@ofrecord/schemas";
import type { z } from "zod";
import { fieldsAt, nearestField } from "./field-names.ts";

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
  constructor(code: ServiceErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.status = statuses[code];
    this.details = details;
  }
}

export const notFound = (what = "That was not found.") => new ServiceError("not_found", what);

/** A Case the caller cannot read, or that is not where they name it. */
export const caseNotFound = () => notFound("That case was not found.");
export const invalid = (message: string, issues?: readonly Issue[]) =>
  new ServiceError("invalid", message, issues === undefined ? {} : { issues });
type IssuePath = (string | number)[];
const issuePath = (path: PropertyKey[]): IssuePath =>
  path.map((p) => (typeof p === "symbol" ? String(p) : p));

/** What an issue says at a field the contract does not name (ADR 0015, section 6). */
export const UNKNOWN_FIELD = "OfRecord does not know this field.";

/** "Did you mean on_behalf_of?" for a field within two edits of one the contract names there. */
const didYouMean = (near: string | undefined) => (near ? ` Did you mean ${near}?` : "");

/** One issue per field the contract does not name, each with the field it most likely meant. */
function unknownFields(
  path: IssuePath,
  keys: readonly string[],
  message: string,
  schema: z.ZodType | undefined,
): Issue[] {
  const known = schema ? fieldsAt(schema, path) : [];
  return keys.map((key) => ({
    path: [...path, key],
    // A contract may say why it refuses a field, as the notice preferences do.
    message: message.startsWith("Unrecognized key")
      ? `${UNKNOWN_FIELD}${didYouMean(nearestField(key, known))}`
      : message,
    code: "unknown_field",
  }));
}

/**
 * A body the contract refuses, each issue as the contract's Issue names it, with its code. Every
 * contract input is strict, so a field it does not name is refused rather than dropped (ADR 0015):
 * each such field is an issue of its own at its path, which names the field it most likely meant
 * when `schema` is given (Stripe's "Did you mean"), and the message names them, since a misspelled
 * field is the likeliest cause of whatever else the request lacks.
 */
export function invalidRequest(error: z.ZodError, schema?: z.ZodType) {
  const issues = error.issues.flatMap(({ code, path, message, ...rest }): Issue[] => {
    const at = issuePath(path);
    if (code === "unrecognized_keys")
      return unknownFields(at, (rest as { keys: string[] }).keys, message, schema);
    const missing = code === "invalid_type" && (rest as { input?: unknown }).input === undefined;
    return [{ path: at, message, code: missing ? "missing_field" : "invalid_value" }];
  });
  return invalid(unknownSummary(issues) ?? "The request is not valid.", issues);
}

/** The message naming the fields a request may not send, and what the first most likely meant. */
export function unknownSummary(issues: readonly Issue[]): string | undefined {
  const unknown = issues.filter((i) => i.code === "unknown_field");
  if (unknown.length === 0) return undefined;
  const near = /Did you mean ([^?]+)\?$/.exec(unknown[0]?.message ?? "")?.[1];
  const names = unknown.map((i) => i.path.join("."));
  return `This request has ${names.length === 1 ? "a field" : "fields"} OfRecord does not accept: ${names.join(", ")}.${didYouMean(names.length === 1 ? near : undefined)}`;
}
const typeSentences: Record<string, string> = {
  int: "Enter a whole number.",
  number: "Enter a number.",
  string: "Enter text.",
};
/** A bound a value breaks, by what holds it: "Enter at most 320 characters.", "Choose at most 100.". */
const boundSentence = (origin: string, side: "most" | "least", n: number | bigint): string =>
  origin === "string"
    ? n === 1 && side === "least"
      ? "Enter a value."
      : `Enter at ${side} ${n} characters.`
    : origin === "array" || origin === "set"
      ? `Choose at ${side} ${n}.`
      : `Enter a number of at ${side} ${n}.`;
/**
 * How a contract is parsed: where the contract names no sentence of its own, a value of the wrong
 * type, out of bounds, not one of the options, or in the wrong format reads in plain language
 * rather than as zod's "Invalid input: expected int, received number".
 */
export const plainParse: z.core.ParseContext<z.core.$ZodIssue> = {
  // Each issue keeps the value it was about, so a missing field is told from a wrong one.
  reportInput: true,
  error: (issue) => {
    if (issue.code === "too_big") return boundSentence(issue.origin, "most", issue.maximum);
    if (issue.code === "too_small") return boundSentence(issue.origin, "least", issue.minimum);
    if (issue.code === "invalid_value") return "Choose one of the options.";
    if (issue.code === "invalid_format")
      return issue.format === "email" ? "Enter an email address." : "Enter it in the right format.";
    if (issue.code !== "invalid_type") return undefined;
    return issue.input === undefined
      ? "Enter a value."
      : (typeSentences[issue.expected] ?? "This value has the wrong type.");
  },
};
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
/** The constraint a database error names, on it or on its cause. */
export const databaseConstraint = (error: unknown): string | undefined =>
  (error as { cause?: { constraint?: string } })?.cause?.constraint ??
  (error as { constraint?: string })?.constraint;
/**
 * A wait the database pool cut short (`@ofrecord/db` `serverPoolLimits`): a lock held past the
 * lock limit (55P03), a statement past its limit (57014), a transaction idle past its limit
 * (25P03), or no client free within the wait; or a session the server ended, by an administrator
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
    code === "57P01" ||
    code === "57P02" ||
    /timeout exceeded when trying to connect/i.test(String((error as Error | undefined)?.message));
  return waited
    ? new ServiceError("unavailable", "OfRecord is busy. Try again in a moment.")
    : null;
}
/** How long to wait before each try again of `whileBusy`: about a quarter, then one second. */
const BUSY_WAITS_MS = [250, 1000];

/**
 * Runs `fn`, trying it again when the database was busy (`unavailable`), up to twice, for a step
 * whose costly work is already done outside it, such as storing an answer a model took half a
 * minute to write (wave 6 fix phase, F3). Any other failure, and the last busy one, is thrown.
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
