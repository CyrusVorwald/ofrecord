import type { KmsPort } from "@ofrecord/ports";

/**
 * A callback's address (ADR 0014, section 3; static review B8): a waiting system's URL often
 * carries a capability signature in its query, as Power Automate's `sig=` does, so the whole
 * address is kept only sealed through the KMS port, bound to its callback, and opened to send;
 * what anyone reads, and what the delivery log keeps, is the address without its query.
 */
const contextOf = (callbackId: string) => ({
  purpose: "callback_url",
  case_callback_id: callbackId,
});

export async function sealCallbackUrl(kms: KmsPort, callbackId: string, url: string) {
  const sealed = await kms.encrypt({
    plaintext: new TextEncoder().encode(url),
    context: contextOf(callbackId),
  });
  return Buffer.from(sealed).toString("base64url");
}

export async function openCallbackUrl(kms: KmsPort, callbackId: string, sealed: string) {
  const plain = await kms.decrypt({
    ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
    context: contextOf(callbackId),
  });
  return new TextDecoder().decode(plain);
}

/** The address as anyone reads it: no query, no fragment. */
export const shownUrl = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}${parsed.search ? "?…" : ""}`;
};
