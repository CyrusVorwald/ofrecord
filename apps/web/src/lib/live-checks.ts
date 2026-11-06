import type { Check, CheckRunView } from "@ofrecord/schemas";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError } from "./api";
import { useLatestAsk } from "./latest-ask";
import { useOnline } from "./online";
import { usePendingIndicator } from "./pending";
import { sameValue } from "./same-value";

// The Checks of a form being filled (docs/client/checks.md, Checks).

type Values = Record<string, unknown>;

/** How long after the last change to a field a Check reads its Checks are asked for. */
export const LIVE_CHECKS_DELAY_MS = 400;

/** The form's fields a Check reads: its `{field}` reads, then the field a value is compared with. */
const fieldsRead = (check: Check): string[] => [
  ...check.reads.flatMap((r) => ("field" in r ? [r.field] : [])),
  ...(check.answer.type === "value" && "field" in check.answer.compare.with
    ? [check.answer.compare.with.field]
    : []),
];

/** Whether every field `check` reads holds the value it was sent with, compared as sent. */
const unchanged = (check: Check, sent: Values, now: Values) =>
  fieldsRead(check).every((slug) => sameValue(sent[slug], now[slug]));

type Answer = { sent: Values; runs: CheckRunView[]; summary: string };
/** The last answer, with the values sent, and the failure of a request newer than it. */
const none = { answer: null as Answer | null, error: null as unknown };

/**
 * Runs the intake form's `checks` while it is filled: `onChange` sends `run-checks` 400 ms after
 * the last change to a field a Check reads, never optimistic and never retried, each request its
 * own write; requests may overlap, and an answer or failure older than the last applied is
 * dropped. A run shows, at its field and in the list, only while every field its Check reads holds
 * the value it was sent with. `ask`, on Start case's intent, sends at once a change not yet sent; a
 * change made offline is sent once the page is online again. `checks-unavailable` stops every send
 * and shows nothing.
 */
export function useLiveChecks({
  projectId,
  processId,
  form,
  checks,
  fields,
}: {
  projectId: string;
  processId: string;
  form: string;
  checks: Check[];
  /** The form's field slugs, in order. */
  fields: string[];
}) {
  const online = useOnline();
  const [now, setNow] = useState<Values>({});
  const [{ answer: last, error }, setShown] = useState(none);
  const [stopped, setStopped] = useState(false);
  // Each field changed since the last send, and each field whose request is out, by its number.
  const [out, setOut] = useState(new Map<string, number>());
  const changed = useRef(new Set<string>());
  const { ask } = useLatestAsk("run-checks");
  // Each request's number, so its fields are cleared when it settles.
  const sent = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const late = usePendingIndicator(out.size > 0);
  const live = checks.length > 0 && !stopped;
  const read = new Set(checks.flatMap(fieldsRead));

  const send = (values: Values) => {
    clearTimeout(timer.current);
    const n = ++sent.current;
    const fields = [...changed.current];
    changed.current = new Set();
    setOut((was) => new Map([...was, ...fields.map((slug) => [slug, n] as const)]));
    void ask({ project_id: projectId, process_id: processId, form, values }).then(
      ({ newest, answer, error: failed }) => {
        setOut((was) => new Map([...was].filter(([, at]) => at !== n)));
        if (failed instanceof ApiError && failed.refusal?.code === "checks-unavailable") {
          setStopped(true);
          return;
        }
        if (!newest) return;
        if (answer)
          setShown({
            answer: { sent: values, runs: answer.items, summary: answer.summary },
            error: null,
          });
        else setShown((was) => ({ ...was, error: failed }));
      },
    );
  };

  // Back online, what changed while offline is sent, with the values as they are then.
  const resend = useEffectEvent(() => {
    if (live && changed.current.size > 0) send(now);
  });
  useEffect(() => {
    clearTimeout(timer.current);
    if (online) resend();
  }, [online]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const answer = live ? last : null;
  const runs = answer?.runs ?? [];
  const fresh = runs.filter((run) => unchanged(run.check_snapshot, answer?.sent ?? {}, now));
  const first = (check: Check) =>
    fieldsRead(check).sort((a, b) => fields.indexOf(a) - fields.indexOf(b))[0];
  return {
    /** After each change to the form, with its values and the field changed. */
    onChange(values: Values, slug: string) {
      setNow(values);
      if (!live || !read.has(slug)) return;
      changed.current.add(slug);
      clearTimeout(timer.current);
      if (online) timer.current = setTimeout(() => send(values), LIVE_CHECKS_DELAY_MS);
    },
    /**
     * On Start case's intent: sends `values` at once when a change is not yet sent or the last
     * request failed; `again`, after a stale submit, drops what is shown and asks anew.
     */
    ask(values: Values, { again = false } = {}) {
      if (!live || !online) return;
      setNow(values);
      if (again) setShown(none);
      if (again || error || changed.current.size > 0) send(values);
    },
    /** The runs with a sentence whose first field read, in the form's order, is `slug`. */
    runsAt: (slug: string) =>
      fresh.filter((run) => run.requester_sentence !== null && first(run.check_snapshot) === slug),
    /** Whether `slug`'s request has been out long enough to show a spinner. */
    pendingAt: (slug: string) => late && out.has(slug),
    /**
     * Whether a held Check, held for a start that sent `sent`, still holds: no field it reads has
     * changed since, and the answer shown does not find it clear.
     */
    holds: ({ check_id }: { check_id: string }, sent?: { intake_values?: Values | undefined }) => {
      const check = checks.find((c) => c.id === check_id);
      const clear = fresh.some((run) => run.check_id === check_id && run.result === "clear");
      return !check || (unchanged(check, sent?.intake_values ?? {}, now) && !clear);
    },
    /**
     * The list above the button, from the first answer or failure: the server's summary while every
     * run of the answer holds, the runs with a sentence that hold, and a failure.
     */
    list:
      live && (answer || error)
        ? {
            summary: fresh.length === runs.length ? (answer?.summary ?? null) : null,
            runs: fresh.filter((run) => run.requester_sentence !== null),
            error,
          }
        : null,
    offline: live && !online,
  };
}
