import type { KmsPort } from "@ofrecord/ports";
import { seal, unseal } from "@ofrecord/service/sealed";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { cookieAt, prefixOf } from "./caller.ts";
import type { ParticipantDone, Typed } from "./email-pages.ts";

/**
 * What a post on an emailed page left to show, carried to the page it redirects to (post, then
 * redirect, then get): a post that changed something, a file added or a decision recorded, never
 * answers with a page itself, so a reload or the back button never sends it again. Sealed with the
 * deployment's key for this link alone, kept in a cookie on the link's own path for ten minutes,
 * and read once.
 */
export interface Flash {
  /** The page again: what was typed, why it was not recorded, and what was done. */
  typed?: Typed;
  /** The page after a recorded decision. */
  decided?: {
    /** A file chosen with an Outcome that takes none, which was not added. */
    fileNotAdded: boolean;
    /** An External Participant's page after: what it says, their files, and what happens next. */
    participant?: ParticipantDone;
  };
}

const COOKIE = "ofrecord_email_flash";
/** A cookie's size every browser keeps, with room for its name and attributes. */
const MOST = 3800;

const contextOf = (linkId: string) => ({ purpose: "email-flash", link: linkId });
/** A kept flash is the page's own, sealed for this link alone: read as it was written. */
const Kept = z.custom<Flash>((v) => typeof v === "object" && v !== null);

/**
 * Keeps `flash` for the link's next page. False when it does not fit a cookie, as a long reason may
 * not: the caller then answers with the page itself, which the page's one-time key keeps from adding
 * a file twice.
 */
export async function keepFlash(
  c: Context,
  kms: KmsPort,
  at: { secret: string; linkId: string; secure: boolean },
  flash: Flash,
): Promise<boolean> {
  const sealed = await seal(kms, flash, contextOf(at.linkId));
  if (sealed.length > MOST) return false;
  setCookie(c, COOKIE, sealed, {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: 600,
    ...cookieAt(at.secure, `/email/${at.secret}`),
  });
  return true;
}

/** The flash the link's last post kept, read once; none when absent, expired, or not this link's. */
export async function takeFlash(
  c: Context,
  kms: KmsPort,
  at: { secret: string; linkId: string; secure: boolean },
): Promise<Flash | undefined> {
  const cookie = cookieAt(at.secure, `/email/${at.secret}`);
  const sealed = getCookie(c, COOKIE, cookie.prefix);
  if (!sealed) return undefined;
  deleteCookie(c, COOKIE, cookie);
  return unseal(kms, Kept, sealed, contextOf(at.linkId)).catch(() => undefined);
}

const CODE_COOKIE = "ofrecord_email_code";
const codeContext = (linkId: string) => ({ purpose: "email-access-code", link: linkId });
/** How long a browser's proof of the code lasts: the cookie's age and the sealed expiry alike. */
const PROOF_SECONDS = 1800;
const Proof = z.object({ proof: z.string(), expires: z.number() });

/**
 * Keeps the proof that this browser entered an External Participant's access code (wave 7): the
 * current code's row and when the proof ends, sealed with the deployment's key for this link alone,
 * in an HttpOnly cookie on the link's own path for thirty minutes; the sealed end holds even if the
 * cookie is kept past its age. Never the code itself. Every post checks the proof
 * again under the Case lock, so a code set since or locked opens nothing.
 */
export async function keepCodeProof(
  c: Context,
  kms: KmsPort,
  at: { secret: string; linkId: string; secure: boolean },
  proof: string,
): Promise<void> {
  const value = { proof, expires: Date.now() + PROOF_SECONDS * 1000 };
  const sealed = await seal(kms, value, codeContext(at.linkId));
  setCookie(c, CODE_COOKIE, sealed, {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: PROOF_SECONDS,
    ...cookieAt(at.secure, `/email/${at.secret}`),
  });
}

/** The access code's proof this browser holds for the link; none when absent, ended, or not this link's. */
export async function codeProof(
  c: Context,
  kms: KmsPort,
  at: { secret: string; linkId: string; secure: boolean },
): Promise<string | undefined> {
  const sealed = getCookie(c, CODE_COOKIE, prefixOf(at.secure, `/email/${at.secret}`));
  if (!sealed) return undefined;
  const held = await unseal(kms, Proof, sealed, codeContext(at.linkId)).catch(() => undefined);
  return held && held.expires > Date.now() ? held.proof : undefined;
}
