/**
 * Every port refuses with a `PortError` carrying a stable code. Messages are plain language and never
 * echo credentials, signed URLs, or file contents. The service maps the storage and source codes to
 * user-facing responses; an identity code goes out as it is, as the API's error code.
 * `unavailable` is a provider that cannot be reached or is not answering, the identity provider's
 * as the PDF renderer's: nothing was refused, and a later try may work.
 * `invalid_input` names an argument the caller shaped wrongly (a page size, a content type); the
 * key and item codes name the thing itself.
 */
export type IdentityErrorCode =
  | "state_mismatch"
  | "nonce_mismatch"
  | "provider_error"
  | "invalid_token"
  | "unavailable";
/** `unauthorized` and `invalid_input` answer a delivery report that is not the provider's or does not parse. */
type EmailErrorCode = "provider_error" | "timeout" | "unauthorized" | "invalid_input";
type StorageErrorCode = "invalid_key" | "invalid_input" | "provider_error";
type KmsErrorCode = "invalid_ciphertext" | "unknown_secret" | "unknown_key" | "retired_key";
type SourceErrorCode =
  | "not_found"
  | "version_changed"
  | "invalid_item"
  | "invalid_input"
  | "provider_error";
/** Only a failure worth retrying; a file that cannot be read answers unsupported instead. */
type DocumentProcessingErrorCode = "provider_error";
/** `unavailable` when the renderer cannot start; `render_failed` when one document could not be rendered. */
type PdfRendererErrorCode = "render_failed" | "unavailable";
/** A timestamp authority's: a digest that is not SHA-256's length is `invalid_input`, never sent. */
type TimestampErrorCode = "provider_error" | "timeout" | "invalid_input";
/**
 * A provider's answer told apart by its status (`codeOfStatus`): `timeout`, `provider_error`, and
 * `rate_limited` are worth trying again; `access_revoked` (the key or token no longer works) and
 * `invalid_request` (the provider will not take the request as sent) are not, nor is
 * `invalid_input`, which is never sent, nor `refused`, the provider's refusal, which would repeat.
 */
type ProviderErrorCode =
  | "timeout"
  | "provider_error"
  | "rate_limited"
  | "access_revoked"
  | "invalid_request";
type ModelErrorCode = ProviderErrorCode | "invalid_input" | "refused";
/** A malformed UEI or day is `invalid_input`, never sent; a 429 is `provider_error` naming the status. */
type AuditFilingsErrorCode = "invalid_input" | "timeout" | "provider_error";
/**
 * `invalid_token` for an inbound request that is not verified; `gone` when the platform says the
 * conversation or the app is gone for the person, which trying again will not change;
 * `access_revoked` when the workspace's token no longer works, so nothing sent with it will;
 * `rate_limited` when it asks the caller to slow down; the rest as the model's.
 */
type ChatErrorCode =
  | "invalid_token"
  | "invalid_input"
  | "timeout"
  | "provider_error"
  | "gone"
  | "access_revoked"
  | "rate_limited";

/** As the model's: a provider's answer by its status, or an input outside the port's limits. */
type TranscriptionErrorCode = ProviderErrorCode | "invalid_input";
/**
 * A meeting platform's (meeting-platform.ts): its tenant's policy withholding transcripts, the app
 * not consented there, a meeting or transcript not found; a calendar's grant ended
 * (`access_revoked`).
 */
type MeetingPlatformErrorCode =
  | "blocked_by_policy"
  | "not_consented"
  | "not_found"
  | "access_revoked"
  | "rate_limited";

/**
 * A context connector: the item is not there, or the account may not read it; a port that reads
 * only with a person's grant was given none (`not_consented`) or one that ended (`access_revoked`);
 * the app asks the caller to slow down; the rest as a source's.
 */
type ContextSourceErrorCode =
  | "not_found"
  | "forbidden"
  | "not_consented"
  | "access_revoked"
  | "rate_limited"
  | "provider_error";

export type PortErrorCode =
  | IdentityErrorCode
  | EmailErrorCode
  | StorageErrorCode
  | KmsErrorCode
  | TimestampErrorCode
  | SourceErrorCode
  | DocumentProcessingErrorCode
  | PdfRendererErrorCode
  | ModelErrorCode
  | AuditFilingsErrorCode
  | ChatErrorCode
  | TranscriptionErrorCode
  | ContextSourceErrorCode
  | MeetingPlatformErrorCode;

export class PortError<C extends PortErrorCode = PortErrorCode> extends Error {
  readonly code: C;
  constructor(code: C, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortError";
    this.code = code;
  }
}

/**
 * A provider's answer with a status other than 2xx, as the vendor client refuses one: the port's
 * code, the status, and how long the provider asked the caller to wait before trying again
 * (`Retry-After`), when it named a wait, so a 401 and a 429 are told apart without reading the
 * message, and the job can wait as long as asked.
 */
export class ProviderRefusal<C extends PortErrorCode = PortErrorCode> extends PortError<C> {
  readonly status: number;
  readonly retryAfterMs?: number;
  /** The call already tried once more in place (`waitOnce`), so its caller tries no more. */
  readonly triedAgain?: true;
  constructor(
    code: C,
    message: string,
    said: { status: number; retryAfterMs?: number; triedAgain?: true },
  ) {
    super(code, message);
    this.status = said.status;
    if (said.retryAfterMs !== undefined) this.retryAfterMs = said.retryAfterMs;
    if (said.triedAgain) this.triedAgain = true;
  }
}

/**
 * A model's refusal to answer (`refused`), with the category the provider names it by, such as
 * Anthropic's `cyber` or `bio`, or null when it names none; never the provider's words. The
 * evaluation set counts refusals by it.
 */
export class ModelRefusal extends PortError<"refused"> {
  readonly category: string | null;
  constructor(message: string, category: string | null) {
    super("refused", message);
    this.category = category;
  }
}

/**
 * The codes trying again will not change (ADR 0006, section 1, Retries): a grant or consent that
 * ended, a policy, a request the provider will not take as sent, a refusal that repeats, a
 * credential or key that does not hold. Every other code, and every error that is not a
 * `PortError`, is worth trying again; some on purpose, such as `retired_key` mid-package, and the
 * PDF renderer's `unavailable` and `render_failed`, which a busy, slow or crashed browser raises and
 * a fresh one clears.
 */
const FINAL = new Set<PortErrorCode>([
  "access_revoked",
  "not_consented",
  "blocked_by_policy",
  "invalid_request",
  "invalid_input",
  "forbidden",
  "refused",
  "unauthorized",
  "invalid_token",
  "invalid_key",
  "invalid_ciphertext",
  "unknown_secret",
  "unknown_key",
  "gone",
]);

/** Whether `error` is a port's refusal that trying again will not change. */
export const isFinal = (error: unknown): boolean =>
  error instanceof PortError && FINAL.has(error.code);

/** Refuses `invalid_input` naming every problem, before anything is sent. */
export function refuseInput(problems: string[]): void {
  if (problems.length) throw new PortError("invalid_input", problems.join(" "));
}

export function isPortError<C extends PortErrorCode>(
  error: unknown,
  code?: C,
): error is PortError<C> {
  return error instanceof PortError && (code === undefined || error.code === code);
}
