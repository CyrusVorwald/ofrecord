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
type IssuePath = (string | number)[];
const issuePath = (path: PropertyKey[]): IssuePath =>
  path.map((p) => (typeof p === "symbol" ? String(p) : p));

/** What an issue says at a field the contract does not name (ADR 0019, section 10). */
const UNKNOWN_FIELD = "OfRecord does not know this field.";

/**
 * A body the contract refuses, each issue as the contract's Issue names it. Every contract input is
 * strict, so a field it does not name is refused rather than dropped (ADR 0019): each such field is
 * an issue of its own at its path, and the message names them, since a misspelled field is the
 * likeliest cause of whatever else the request lacks.
 */
export function invalidRequest(error: z.ZodError) {
  const issues = error.issues.flatMap(({ code, path, message, ...rest }): Issue[] =>
    code === "unrecognized_keys"
      ? (rest as { keys: string[] }).keys.map((key) => ({
          path: [...issuePath(path), key],
          // A contract may say why it refuses a field, as the notice preferences do.
          message: message.startsWith("Unrecognized key") ? UNKNOWN_FIELD : message,
        }))
      : [{ path: issuePath(path), message }],
  );
  const unknown = issues.filter((i) => i.message === UNKNOWN_FIELD).map((i) => i.path.join("."));
  return invalid(
    unknown.length === 0
      ? "The request is not valid."
      : `This request has ${unknown.length === 1 ? "a field" : "fields"} OfRecord does not accept: ${unknown.join(", ")}.`,
    issues,
  );
}
const typeSentences: Record<string, string> = {
  int: "Enter a whole number.",
  number: "Enter a number.",
  string: "Enter text.",
};
/**
 * How a contract is parsed: a value of the wrong type, where the contract names no sentence of its
 * own, reads in plain language rather than as zod's "Invalid input: expected int, received number".
 */
export const plainParse: z.core.ParseContext<z.core.$ZodIssue> = {
  error: (issue) =>
    issue.code !== "invalid_type"
      ? undefined
      : issue.input === undefined
        ? "Enter a value."
        : (typeSentences[issue.expected] ?? "This value has the wrong type."),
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
