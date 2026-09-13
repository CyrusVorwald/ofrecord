/**
 * Every port refuses with a `PortError` carrying a stable code. Messages are plain language and never
 * echo credentials, signed URLs, or file contents; the service maps codes to user-facing responses.
 */
export type IdentityErrorCode =
  | "state_mismatch"
  | "nonce_mismatch"
  | "provider_error"
  | "invalid_token"
  | "discovery_failed";
export type EmailErrorCode = "provider_error";
export type StorageErrorCode = "invalid_key" | "provider_error";
export type KmsErrorCode = "unknown_key" | "invalid_ciphertext" | "unknown_secret";
export type SourceErrorCode = "not_found" | "version_changed" | "invalid_item" | "provider_error";

export type PortErrorCode =
  | IdentityErrorCode
  | EmailErrorCode
  | StorageErrorCode
  | KmsErrorCode
  | SourceErrorCode;

export class PortError extends Error {
  readonly code: PortErrorCode;
  constructor(code: PortErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortError";
    this.code = code;
  }
}

export const isPortError = (error: unknown, code?: PortErrorCode): error is PortError =>
  error instanceof PortError && (code === undefined || error.code === code);
