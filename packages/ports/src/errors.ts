/**
 * Every port refuses with a `PortError` carrying a stable code. Messages are plain language and never
 * echo credentials, signed URLs, or file contents. The service maps the storage and source codes to
 * user-facing responses; an identity code goes out as it is, as the API's error code.
 * `invalid_input` names an argument the caller shaped wrongly (a page size, a content type); the
 * key and item codes name the thing itself.
 */
export type IdentityErrorCode =
  | "state_mismatch"
  | "nonce_mismatch"
  | "provider_error"
  | "invalid_token"
  | "discovery_failed";
/** `unauthorized` and `invalid_input` answer a delivery report that is not the provider's or does not parse. */
type EmailErrorCode = "provider_error" | "unauthorized" | "invalid_input";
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
/**
 * `timeout` and `provider_error` are worth trying again; `invalid_input` is never sent, and
 * `refused`, the provider's refusal, would repeat, so neither is tried again.
 */
type ModelErrorCode = "timeout" | "provider_error" | "invalid_input" | "refused";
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

/** As the model's: a stalled or failing provider, or an input outside the port's limits. */
type TranscriptionErrorCode = "timeout" | "provider_error" | "invalid_input";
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

export function isPortError<C extends PortErrorCode>(
  error: unknown,
  code?: C,
): error is PortError<C> {
  return error instanceof PortError && (code === undefined || error.code === code);
}
