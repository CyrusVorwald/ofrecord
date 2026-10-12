import type { ErrorCode, Issue, Refusal } from "@ofrecord/schemas";
import type { z } from "zod";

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
export const invalid = (message: string, issues?: readonly Issue[]) =>
  new ServiceError("invalid", message, issues === undefined ? {} : { issues });
/** A body the contract refuses, each issue as the contract's Issue names it. */
export const invalidRequest = (error: z.ZodError) =>
  invalid(
    "The request is not valid.",
    error.issues.map(({ path, message }) => ({
      path: path.map((p) => (typeof p === "symbol" ? String(p) : p)),
      message,
    })),
  );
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
