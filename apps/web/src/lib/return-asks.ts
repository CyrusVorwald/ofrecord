import { useEffect, useState } from "react";
import { apiFetch, type Output } from "./api";
import type { Body } from "./command";
import { uuidv7 } from "./ids";
import { LIVE_CHECKS_DELAY_MS } from "./live-checks";
import { useNewest } from "./newest";
import { useOnline } from "./online";
import { usePendingIndicator } from "./pending";

// The asks a Return carries, as the reviewer writes its reason (docs/client-architecture.md, Checks (A)).

type Answer = Output<"suggest-return-asks">;
export type Candidate = Answer["candidates"][number];
type Ask = NonNullable<Body<"decide">["asks"]>[number];

/** A candidate's key: what it is about. */
export const keyOf = (c: Pick<Candidate, "about">) => JSON.stringify(c.about);

/**
 * The asks of a Return of `requirementId`, open while an Outcome that returns is under intent:
 * `suggest-return-asks` is sent 400 ms after it comes under intent or the reason last changed,
 * each request a write of its own, never retried; the latest answer stays while the next is read,
 * and an answer or failure older than the last applied is dropped. A suggestion once shown is kept,
 * with the run that suggested it, until the reviewer removes it, and a removal holds across
 * answers. `extra(outcome)` is what the decision sends for that Outcome.
 */
export function useReturnAsks({
  projectId,
  caseId,
  requirementId,
  returning,
  intended,
  reason,
  enabled,
  kept,
}: {
  projectId: string;
  caseId: string;
  requirementId: string;
  /** The Outcomes the reader may choose that return. */
  returning: string[];
  /** The Outcome under intent, if any. */
  intended: string | undefined;
  reason: string;
  /** Whether the process names asks on a return. */
  enabled: boolean;
  /** Where the reviewer's own asks are kept, when not in the hook's own state. */
  kept?: { own: string[]; setOwn: (own: string[]) => void } | undefined;
}) {
  const outcome = returning.find((o) => o === intended);
  const online = useOnline();
  const newest = useNewest();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [out, setOut] = useState(0);
  // Each suggestion shown, by key, with the run that first suggested it.
  const [shown, setShown] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  // The reviewer's own asks, where the caller keeps them (unsent on the server), else here.
  const [ownHere, setOwnHere] = useState<string[]>([]);
  const own = kept?.own ?? ownHere;
  const setOwn = (next: (was: string[]) => string[]) =>
    kept ? kept.setOwn(next(kept.own)) : setOwnHere(next);
  const live = enabled && outcome !== undefined;
  const pending = usePendingIndicator(out > 0 && answer === null);

  useEffect(() => {
    if (!live || !online) return;
    const send = () => {
      const n = newest.next();
      setOut((was) => was + 1);
      apiFetch(
        "suggest-return-asks",
        {
          project_id: projectId,
          case_id: caseId,
          requirement_id: requirementId,
          outcome: outcome as string,
          ...(reason.trim() ? { rationale: reason } : {}),
        },
        { idempotencyKey: uuidv7() },
      )
        .then((a) => {
          if (!newest.apply(n)) return;
          setAnswer(a);
          setError(null);
          const suggested = a.candidates.flatMap((c) =>
            c.suggested && c.check_run_id ? [[keyOf(c), c.check_run_id]] : [],
          );
          setShown((was) => ({ ...Object.fromEntries(suggested), ...was }));
        })
        .catch((failed: unknown) => newest.apply(n) && setError(failed))
        .finally(() => setOut((was) => was - 1));
    };
    const timer = setTimeout(send, LIVE_CHECKS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [live, online, reason, outcome]);

  const candidates = answer?.candidates ?? [];
  const asked = (key: string) => !removed.includes(key) && (key in shown || added.includes(key));
  const chosen = candidates.filter((c) => asked(keyOf(c)));
  const asks: Ask[] = [
    ...chosen.map((c): Ask => {
      const run = shown[keyOf(c)];
      return run
        ? { about: c.about, origin: "suggested", check_run_id: run }
        : { about: c.about, origin: "named" };
    }),
    ...own.map((text): Ask => ({ about: { other: true }, origin: "named", text })),
  ];
  return {
    live,
    pending,
    // Over a blank reason nothing is suggested, so the line waits for one.
    line: reason.trim() ? (answer?.line ?? null) : null,
    error,
    /** The asks shown, each by its key, in the server's order, then the reviewer's own. */
    chosen: [
      ...chosen.map((c) => ({ key: keyOf(c), text: c.text })),
      ...own.map((text, i) => ({ key: `own-${i}`, text })),
    ],
    /** The candidates not yet asked, for Add ask. */
    addable: candidates.filter((c) => !asked(keyOf(c))),
    add: (key: string) => {
      setAdded((was) => [...was, key]);
      setRemoved((was) => was.filter((k) => k !== key));
    },
    addOwn: (text: string) => setOwn((was) => [...was, text.trim()]),
    remove: (key: string) => {
      const mine = /^own-(\d+)$/.exec(key);
      if (mine) setOwn((was) => was.filter((_, i) => i !== Number(mine[1])));
      setRemoved((was) => [...was, key]);
    },
    /** What a decision with `chosen` carries: the asks, for the returning Outcome. */
    extra: (chosenOutcome: string): { asks?: Ask[] } =>
      live && chosenOutcome === outcome && asks.length ? { asks } : {},
  };
}
export type ReturnAsksState = ReturnType<typeof useReturnAsks>;
