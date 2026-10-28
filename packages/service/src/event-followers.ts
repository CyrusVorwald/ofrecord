import type { EventFollower } from "./registry/definition.ts";
import { judgementFollower } from "./views/judge-queue.ts";
import { dispatchFollower } from "./webhooks/dispatch-queue.ts";

/**
 * What every transaction that writes events queues beside them: the webhooks' and callbacks'
 * dispatch, and the judging of View subscriptions. `createService` gives it to the registry, and
 * work that writes its events outside an operation passes it to `writeEvents` itself.
 */
export const eventFollowers: readonly EventFollower[] = [dispatchFollower, judgementFollower];
