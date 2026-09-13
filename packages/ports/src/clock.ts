/** The current time, injected so expiry and deadlines are testable. */
export interface Clock {
  now(): Date;
}
