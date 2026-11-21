import { tooManyRequests } from "../errors.ts";

/** How many assistant turns, answers and case briefs together, one person may have worked at once. */
const RUNNING_PER_PERSON = 3;

/**
 * The turns each person has being worked in this process (quality api A-7). The count is kept by the
 * service, so every route that runs `ask-assistant` or `draft-case-brief` holds to it: the followed
 * stream and the plain call alike. It is per process, as `limiter.ts`'s limiters are (runtime R1-8);
 * turns are now stored as `running` (service F-1), so it could read those instead.
 */
const running = new Map<string, number>();

/**
 * Takes one of the person's places, or refuses 429 when all three are taken, with no wait: a place
 * frees when one of the three turns ends, which no one knows ahead. The answer gives the
 * place back; giving it back twice gives back one.
 */
export function reserveTurn(actorId: string): () => void {
  const now = running.get(actorId) ?? 0;
  if (now >= RUNNING_PER_PERSON)
    throw tooManyRequests(
      "Three answers are already being worked for you. Wait for one to finish.",
    );
  running.set(actorId, now + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (running.get(actorId) ?? 1) - 1;
    if (left > 0) running.set(actorId, left);
    else running.delete(actorId);
  };
}
