import type { KmsPort } from "@ofrecord/ports";
import { z } from "zod";
import { seal, unseal } from "../sealed.ts";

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

export const sealCallbackUrl = (kms: KmsPort, callbackId: string, url: string) =>
  seal(kms, url, contextOf(callbackId));

export const openCallbackUrl = (kms: KmsPort, callbackId: string, sealed: string) =>
  unseal(kms, z.string(), sealed, contextOf(callbackId));

/** The address as anyone reads it: no query, no fragment. */
export const shownUrl = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}${parsed.search ? "?…" : ""}`;
};
