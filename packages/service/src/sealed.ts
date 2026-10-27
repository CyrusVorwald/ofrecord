import type { KmsPort } from "@ofrecord/ports";
import type { z } from "zod";

/**
 * The one way the service seals a value through the KMS port (static review N-seal): the value as
 * JSON, encrypted under a context naming what it belongs to, such as its purpose, Organization and
 * row, so a sealed value copied to another row or Organization does not open, as AWS KMS's
 * encryption context and Tink's associated data bind a ciphertext to its record. Kept as base64url
 * text. Every caller names its context, so no value is sealed unbound.
 */
export type SealContext = Record<string, string>;

/** `value` sealed under `context`, as text. */
export async function seal(kms: KmsPort, value: unknown, context: SealContext): Promise<string> {
  const sealed = await kms.encrypt({
    plaintext: new TextEncoder().encode(JSON.stringify(value)),
    context,
  });
  return Buffer.from(sealed).toString("base64url");
}

/**
 * What `seal` sealed under the same context, read as `schema`; throws when the KMS refuses it (a
 * foreign or changed value, or another context) or `schema` refuses what it holds.
 */
export async function unseal<S extends z.ZodType>(
  kms: KmsPort,
  schema: S,
  sealed: string,
  context: SealContext,
): Promise<z.output<S>> {
  const plain = await kms.decrypt({
    ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
    context,
  });
  return schema.parse(JSON.parse(new TextDecoder().decode(plain)));
}

/**
 * A sealed value that stops working at its `expires_at` (a sign-in's state, a Connect token): ok
 * while it works, expired with what it held once it lapsed, and invalid when it does not open as
 * `schema` under `context`.
 */
export async function unsealFresh<S extends z.ZodType<{ expires_at: number }>>(
  kms: KmsPort,
  schema: S,
  sealed: string,
  context: SealContext,
  now: Date,
): Promise<
  | { ok: true; value: z.output<S> }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "expired"; value: z.output<S> }
> {
  const value = await unseal(kms, schema, sealed, context).catch(() => undefined);
  if (value === undefined) return { ok: false, reason: "invalid" };
  return value.expires_at > now.getTime()
    ? { ok: true, value }
    : { ok: false, reason: "expired", value };
}
