import { useSyncExternalStore } from "react";
import { answerOf, subscribeAnswers } from "./api";

/**
 * A write's refusal as it stands now: the browser's own at once, and once the server's dry run of
 * the same request answers, with what only the server found merged in (owner, 24 October;
 * `withServer` in `src/lib/api.ts`). Any other error, or none, as it is.
 */
export function useAnswer<E>(error: E): E {
  return useSyncExternalStore(
    subscribeAnswers,
    () => answerOf(error),
    () => error,
  );
}
