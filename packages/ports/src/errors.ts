/**
 * Every port refuses with a `PortError` carrying a stable code. Messages are plain language and never
 * echo credentials, signed URLs, or file contents; the service maps codes to user-facing responses.
 * `invalid_input` names an argument the caller shaped wrongly (a page size, a content type); the
 * key and item codes name the thing itself.
 */
export type IdentityErrorCode =
  | "state_mismatch"
  | "nonce_mismatch"
  | "provider_error"
  | "invalid_token"
  | "discovery_failed";
export type EmailErrorCode = "provider_error";
export type StorageErrorCode = "invalid_key" | "invalid_input" | "provider_error";
export type KmsErrorCode = "unknown_key" | "invalid_ciphertext" | "unknown_secret";
export type SourceErrorCode =
  | "not_found"
  | "version_changed"
  | "invalid_item"
  | "invalid_input"
  | "provider_error";
/** Only a failure worth retrying; a file that cannot be read answers unsupported instead. */
export type DocumentProcessingErrorCode = "provider_error";
/** `unavailable` when the renderer cannot start; `render_failed` when one document could not be rendered. */
export type PdfRendererErrorCode = "render_failed" | "unavailable";

export type PortErrorCode =
  | IdentityErrorCode
  | EmailErrorCode
  | StorageErrorCode
  | KmsErrorCode
  | SourceErrorCode
  | DocumentProcessingErrorCode
  | PdfRendererErrorCode;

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
