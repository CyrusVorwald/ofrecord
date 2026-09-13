import type { Clock } from "@ofrecord/ports";

/** Development adapters. The rest arrive in work package 4. */
export const systemClock: Clock = { now: () => new Date() };
