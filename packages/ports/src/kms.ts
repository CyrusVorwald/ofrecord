/**
 * Keys and secrets. `encrypt` and `decrypt` bind an optional context as additional authenticated
 * data; `getSecret` is how platform secrets reach the process (docs/security.md).
 */
export interface KmsPort {
  /** The key this deployment encrypts application data under, such as a session's ID token. */
  readonly keyId: string;
  encrypt(input: {
    keyId: string;
    plaintext: Uint8Array;
    context?: Record<string, string>;
  }): Promise<Uint8Array>;
  /** Refuses with `unknown_key` or `invalid_ciphertext`; a wrong context is `invalid_ciphertext`. */
  decrypt(input: {
    keyId: string;
    ciphertext: Uint8Array;
    context?: Record<string, string>;
  }): Promise<Uint8Array>;
  /** Refuses with `unknown_secret`. */
  getSecret(name: string): Promise<string>;
}
