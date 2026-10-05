/**
 * Keys and secrets. `encrypt` and `decrypt` bind an optional context as additional authenticated
 * data; `getSecret` is how platform secrets reach the process (docs/security.md).
 */
export interface KmsPort {
  encrypt(input: { plaintext: Uint8Array; context?: Record<string, string> }): Promise<Uint8Array>;
  /** Refuses with `invalid_ciphertext`, which a wrong context is too. */
  decrypt(input: { ciphertext: Uint8Array; context?: Record<string, string> }): Promise<Uint8Array>;
  /** Refuses with `unknown_secret`. */
  getSecret(name: string): Promise<string>;
}
