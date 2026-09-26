import { createHash, randomBytes } from "node:crypto";

/**
 * Random secrets handed out once and stored only as their SHA-256 hash (docs/security.md, Encryption
 * and secrets): a session cookie and an emailed link are both 32 random bytes in base64url.
 */
export const newSecret = (): string => randomBytes(32).toString("base64url");

export const hashSecret = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");
