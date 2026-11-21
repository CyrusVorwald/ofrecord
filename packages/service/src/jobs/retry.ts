import { isFinal } from "@ofrecord/ports";
import { ServiceError } from "../errors.ts";

/** The longest a provider's `Retry-After` may hold a job back; a longer wait is held to it, the backoff's own cap. */
const MAX_WAIT_MS = 3_600_000;

/** A service refusal that a later try can clear: a write that raced another, a request still in flight, or a limit. */
const CLEARS_LATER = new Set(["conflict", "in_flight", "too_many_requests"]);

/**
 * What a failed attempt means for the next (ADR 0006, section 1, Retries): `final` when trying again
 * will not change it, a port's final code (`isFinal`) or the service's own refusal below 500 but a
 * conflict, as Active Job's `discard_on` and BullMQ's `UnrecoverableError` decide it from the error;
 * `notBefore` when the provider named a wait (an error's `retryAfterMs`), read through the error's
 * causes, since a job that gathers several refusals (the Checks path) rethrows one naming the longest
 * as its cause.
 *
 * A job must never throw the service's own refusal below 500 for a state that may still clear, such
 * as an upload not yet arrived (`uploadMissing`): it would end the job at its first try. Such a job
 * throws a plain error, or `unavailable`, to be tried again.
 */
export function retryOf(error: unknown, now: Date): { final: boolean; notBefore?: Date } {
  const final =
    isFinal(error) ||
    (error instanceof ServiceError && error.status < 500 && !CLEARS_LATER.has(error.code));
  let wait: number | undefined;
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 4; depth++) {
    const named = (e as { retryAfterMs?: unknown }).retryAfterMs;
    // Only a real wait: a NaN or an infinite one would make no instant to wait until.
    if (typeof named === "number" && Number.isFinite(named) && named >= 0) {
      wait = named;
      break;
    }
    e = e.cause;
  }
  if (final || wait === undefined) return { final };
  return { final, notBefore: new Date(now.getTime() + Math.min(wait, MAX_WAIT_MS)) };
}
