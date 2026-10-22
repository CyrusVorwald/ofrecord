import { type Clock, PortError } from "@ofrecord/ports";
import { createLocalJWKSet, errors, type JSONWebKeySet, type JWK } from "jose";

/** Keys are read again after a day, as Microsoft asks, or when a token names one not yet known. */
const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
/** A token naming an unknown key reads the keys again at most this often. */
const REFETCH_MS = 5 * 60 * 1000;

/** A key set as read, its keys as published (with what `createLocalJWKSet` drops), and when. */
export interface HeldKeys {
  set: ReturnType<typeof createLocalJWKSet>;
  raw: (JWK & Record<string, unknown>)[];
  at: number;
}

/**
 * A Microsoft key set held as Microsoft's signing key rollover guidance asks
 * (https://learn.microsoft.com/en-us/entra/identity-platform/signing-key-rollover): read again
 * after a day, and once more, at most every five minutes, when a token names a key not yet known,
 * so a key rotated in is trusted without a restart. One read runs at a time, shared by every
 * sign-in waiting on it. When the key service cannot be read and keys are already held, they are
 * used as they are, as Bot Framework does (`openIdMetadata.js`), rather than failing every
 * request while the service is away; without held keys the failure is `provider_error`.
 */
export function heldKeys(options: {
  /** The key set, read from the service. */
  read: () => Promise<JSONWebKeySet>;
  /** What a message calls the key service. */
  who: string;
  clock: Clock;
  log?: (message: string) => void;
}) {
  const { read, who, clock, log } = options;
  let keys: HeldKeys | undefined;
  let reading: Promise<HeldKeys> | undefined;

  async function fetchKeys(now: number): Promise<HeldKeys> {
    const set = await read();
    try {
      return { set: createLocalJWKSet(set), raw: set.keys as HeldKeys["raw"], at: now };
    } catch (cause) {
      throw new PortError("provider_error", `The ${who} answered no key set.`, { cause });
    }
  }

  function readKeys(now: number): Promise<HeldKeys> {
    reading ??= fetchKeys(now)
      .then(
        (fresh) => {
          keys = fresh;
          return fresh;
        },
        (error: unknown) => {
          if (!keys) throw error;
          // Tried again in five minutes, not on every request while the service is away.
          keys = { ...keys, at: now - KEYS_TTL_MS + REFETCH_MS };
          log?.(
            `The ${who} could not be read again; the held keys are used. ${(error as Error).message}`,
          );
          return keys;
        },
      )
      .finally(() => {
        reading = undefined;
      });
    return reading;
  }

  /**
   * `check` with the held keys, read first when there are none or they are a day old; when it
   * refuses a token for a key the set does not hold (jose's `JWKSNoMatchingKey`, as the error or
   * its cause), the keys are read once more and `check` runs again.
   */
  return async function withKeys<T>(check: (keys: HeldKeys) => Promise<T>): Promise<T> {
    const now = clock.now().getTime();
    const held = keys && now - keys.at < KEYS_TTL_MS ? keys : await readKeys(now);
    try {
      return await check(held);
    } catch (error) {
      const unknownKey =
        error instanceof errors.JWKSNoMatchingKey ||
        (error as Error).cause instanceof errors.JWKSNoMatchingKey;
      if (!unknownKey || !keys || now - keys.at < REFETCH_MS) throw error;
    }
    return check(await readKeys(now));
  };
}
