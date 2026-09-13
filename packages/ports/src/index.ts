/** Ports the core depends on. Adapters implement them; a deployment profile selects adapters. See ADR 0006. */

export interface Clock {
  now(): Date;
}

export interface IdentityPort {
  /** Verify a bearer token or session and return the subject claims, or null. */
  authenticate(
    credential: string,
  ): Promise<{ subject: string; issuer: string; email?: string } | null>;
}

export interface EmailPort {
  send(message: {
    to: string;
    subject: string;
    html: string;
    text: string;
  }): Promise<{ id: string }>;
}

export interface StoragePort {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  signedDownloadUrl(key: string, ttlSeconds: number): Promise<string>;
}

export interface KmsPort {
  encrypt(plaintext: Uint8Array, keyId: string): Promise<Uint8Array>;
  decrypt(ciphertext: Uint8Array, keyId: string): Promise<Uint8Array>;
}

export interface DocumentSourceItem {
  id: string;
  name: string;
  version: string;
  contentType: string;
}

export interface DocumentSourcePort {
  list(prefix: string): Promise<DocumentSourceItem[]>;
  fetch(itemId: string, version: string): Promise<{ bytes: Uint8Array; item: DocumentSourceItem }>;
}

export interface ModelPort {
  complete(input: { prompt: string; maxTokens: number }): Promise<{ text: string }>;
}

export interface Ports {
  clock: Clock;
  identity: IdentityPort;
  email: EmailPort;
  storage: StoragePort;
  kms: KmsPort;
  documentSource: DocumentSourcePort;
  model?: ModelPort;
}
