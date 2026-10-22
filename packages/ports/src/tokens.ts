import type { Clock } from "./clock.ts";
import { PortError } from "./errors.ts";
import type { JsonObject } from "./json.ts";

/** A token and the instant it ends, in milliseconds; no end is held for good. */
export interface Expiring<T> {
  value: T;
  expiresAt?: number;
}

export interface HeldToken<T> {
  get(): Promise<T>;
  /** Forgets the held token, as after a 401 says it no longer works. */
  drop(): void;
}

/** How long a renewal beside the call waits after one failed, so a refusing service is not asked at the call rate. */
const RENEW_PAUSE_MS = 5000;

/**
 * A token held in memory until near its end, as the AWS SDK and Google's auth library hold one:
 * served as it is until `advisoryMs` before it ends; inside that window renewed beside the call
 * while the held one still serves, a renewal that fails kept for the next use; inside `mandatoryMs`
 * the call waits for the renewal. One renewal runs at a time, shared by every call that waits, and
 * one beside the call that failed is not tried again for five seconds.
 */

export function heldToken<T>(
  fetchToken: () => Promise<Expiring<T>>,
  { advisoryMs, mandatoryMs, clock }: { advisoryMs: number; mandatoryMs: number; clock: Clock },
): HeldToken<T> {
  let held: Expiring<T> | undefined;
  let renewal: Promise<Expiring<T>> | undefined;
  /** When a renewal beside the call last failed, so the next waits a few seconds. */
  let failedAt = Number.NEGATIVE_INFINITY;
  const renew = () =>
    (renewal ??= fetchToken()
      .then((token) => (held = token))
      .finally(() => {
        renewal = undefined;
      }));
  return {
    drop: () => {
      held = undefined;
    },
    async get() {
      const left = (held?.expiresAt ?? Number.POSITIVE_INFINITY) - clock.now().getTime();
      if (held && left > advisoryMs) return held.value;
      if (held && left > mandatoryMs) {
        const now = clock.now().getTime();
        if (now - failedAt >= RENEW_PAUSE_MS)
          renew().catch(() => {
            failedAt = now;
          });
        return held.value;
      }
      return (await renew()).value;
    },
  };
}

/**
 * An OAuth 2.0 token endpoint's answer (RFC 6749, section 5.1): its access token and when it ends,
 * an hour from `now` when `expires_in` is absent; `provider_error` naming `who` when it holds none.
 */
export function accessTokenOf(answered: JsonObject, who: string, now: number): Expiring<string> {
  const { access_token, expires_in } = answered;
  const seconds = expires_in === undefined ? 3600 : Number(expires_in);
  if (typeof access_token !== "string" || !access_token || !(seconds > 0))
    throw new PortError("provider_error", `The ${who} answered a body that is not a token.`);
  return { value: access_token, expiresAt: now + seconds * 1000 };
}
