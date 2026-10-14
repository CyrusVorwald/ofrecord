/**
 * Keys and secrets. `encrypt` and `decrypt` bind an optional context as additional authenticated
 * data; `getSecret` is how platform secrets reach the process (docs/security.md). `signingKeys` and
 * `sign` seal what the deployment issues, its Audit packages (docs/security.md, Signing keys).
 */
export interface KmsPort {
  encrypt(input: { plaintext: Uint8Array; context?: Record<string, string> }): Promise<Uint8Array>;
  /** Refuses with `invalid_ciphertext`, which a wrong context is too. */
  decrypt(input: { ciphertext: Uint8Array; context?: Record<string, string> }): Promise<Uint8Array>;
  /** Refuses with `unknown_secret`. */
  getSecret(name: string): Promise<string>;
  /**
   * Every key this deployment has signed with, newest first. The newest that is not retired is the
   * one in use; a retired key is kept so what it signed can still be checked.
   */
  signingKeys(): Promise<SigningKey[]>;
  /**
   * An ECDSA P-256 signature of the SHA-256 of `data`, DER-encoded, with the key in use. Refuses
   * with `unknown_key` for a key it does not hold and `retired_key` for one no longer in use.
   */
  sign(input: { keyId: string; data: Uint8Array }): Promise<Uint8Array>;
}

/** One signing key's public half, as the deployment publishes it. */
export interface SigningKey {
  /** Lowercase hex SHA-256 of `publicKey`: the key's fingerprint, which a package prints. */
  id: string;
  /** ECDSA over P-256 with SHA-256, which every cloud KMS and FIPS 140 module offers. */
  algorithm: "ES256";
  /** SubjectPublicKeyInfo, DER. */
  publicKey: Uint8Array;
  /** The key's certificate first, then any issuer up to a root, DER. */
  certificates: Uint8Array[];
  activeFrom: Date;
  retiredAt: Date | null;
}
