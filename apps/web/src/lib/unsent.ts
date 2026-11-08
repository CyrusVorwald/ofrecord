import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import { keys } from "./keys";
import { busy, change, flush, release, type Slot, slotIfAny, slotOf } from "./outbox";

// A person's unsent words, kept on the server for them alone (docs/client-architecture.md,
// Unsent words; DECISIONS.md): a comment, a reply, a decision's reason, a Return's own asks, an
// intake form's values before its case is started, or an editor's draft of a definition's next
// version (wave 7).

/**
 * Where they are written: a case, a record, a process's intake form before its case starts, or a
 * process, form, or policy whose next version is being edited.
 */
export type UnsentSubject =
  | { case_id: string }
  | { record_id: string }
  | { process_id: string }
  | { form_id: string }
  | { policy_id: string }
  | { object_id: string };

/** Saved this long after typing stops, as Slack saves a draft (`draftDelay` 1000). */
export const UNSENT_DELAY_MS = 1000;

/** The caller's unsent words on a case or a record, read when its page opens. */
export const unsentList = (subject: UnsentSubject) => ({
  queryKey: keys.lists("unsent", subject),
  queryFn: async () => {
    // When the read left, so what it found is weighed against the saves answered before it.
    const readAt = Date.now();
    return { ...(await apiFetch("list-unsent-texts", subject)), readAt };
  },
  // Read when a page opens; this tab's own typing keeps it current after (`remember`), and
  // `unsent_text.changed` reads it again when another device's save lands.
  refetchOnWindowFocus: false,
});

/** A place's newest words, stamped with when they were typed, in this tab's order. */
interface Words {
  text: string;
  at: number;
}
type WordsSlot = Slot<Words, undefined, unknown>;

let lastStamp = 0;
/** Strictly later than the last, even within one millisecond. */
const stamp = () => {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
};

const idOf = (subject: UnsentSubject, place: string) => JSON.stringify(["unsent", subject, place]);

/**
 * One place's words on their way to the server, through the outbox (`lib/outbox.ts`), as Slack's
 * draft sync sends them: each stamped with when it was typed (`client_at`), which the server weighs
 * so a save that lands late never overtakes a newer one, a send's clear included.
 *
 * The place leaves the outbox once no field shows it, nothing typed there waits, and no read of its
 * list is out (runtime R2-18). Its last answer's time goes with it, which is safe: that time only
 * marks a read that left before the last save was answered as older, and a read out when the
 * place would leave holds it until that read lands, so every read after left after the save and is
 * taken as it is.
 */
function slotFor(subject: UnsentSubject, place: string, client: QueryClient): WordsSlot {
  return slotOf<Words, undefined, unknown>(idOf(subject, place), {
    send: (entry, options) =>
      apiFetch(
        "save-unsent-text",
        {
          ...subject,
          place,
          body: entry.body.text,
          client_at: new Date(entry.body.at).toISOString(),
        },
        { idempotencyKey: entry.key, ...options },
      ),
    pin: () => undefined,
    holds: (again) => {
      const queries = client.getQueryCache();
      const read = queries?.find({ queryKey: unsentList(subject).queryKey, exact: true });
      if (read?.state.fetchStatus !== "fetching") return false;
      // Removed, as signing out clears every read, the read never lands: the place goes now.
      const stop = queries.subscribe((event) => {
        if (event.query !== read) return;
        if (event.type !== "removed" && read.state.fetchStatus === "fetching") return;
        stop();
        again();
      });
      return true;
    },
  });
}

/**
 * Whether a read of the place shows another device's newer words, to fill the field with: nothing
 * typed here waits to be answered, and the read left after the last save here was answered, so it
 * holds that save or something newer. A read with no time, set by hand, is taken as it is.
 */
const newerElsewhere = (slot: WordsSlot | undefined, readAt: number | undefined) =>
  slot === undefined || (!busy(slot) && (readAt ?? Number.POSITIVE_INFINITY) > slot.answeredAt);

/**
 * One place's unsent words: what the page read of the server's, kept in step as they are typed so
 * the field shown again in this tab opens with them, and when the read arrives after the field
 * showed, `onArrive` hears it; `keep` stores them on the server a second after typing stops, and
 * `clear` forgets them, after a send.
 */
export function useUnsentText(
  subject: UnsentSubject | undefined,
  place: string,
  onArrive?: (body: string) => void,
) {
  const queryClient = useQueryClient();
  const listed = unsentList(subject ?? { case_id: "" });
  type Listed = Awaited<ReturnType<typeof listed.queryFn>>;
  const bodyIn = (data: Listed | undefined) => data?.items.find((u) => u.place === place)?.body;
  const [text, setText] = useState(
    () => (subject && bodyIn(queryClient.getQueryData<Listed>(listed.queryKey))) || "",
  );
  const kept = useQuery({ ...listed, enabled: subject !== undefined });
  // The place's slot is looked up when it is used, never held from a render: a field shown again
  // (StrictMode, a remount) may find the slot it last saw already gone from the outbox.
  const id = subject ? idOf(subject, place) : undefined;
  const subjectNow = useRef(subject);
  // What the server keeps fills the field when it is newer than what was typed here: the first
  // read, or another device's words, which its change on the event stream reads again (Slack's
  // `draft_update`), a send there included.
  const shown = useRef(text);
  // Read as they are now when the read arrives, so a new callback or slot asks nothing again.
  const arrive = useRef(onArrive);
  // Kept current after each render, never while rendering (React's rule for refs).
  useLayoutEffect(() => {
    subjectNow.current = subject;
    shown.current = text;
    arrive.current = onArrive;
  });
  useEffect(() => {
    const slot = id === undefined ? undefined : slotIfAny<Words, undefined, unknown>(id);
    if (!kept.data || !newerElsewhere(slot, kept.data.readAt)) return;
    const stored = kept.data.items.find((u) => u.place === place)?.body ?? "";
    if (stored === shown.current) return;
    setText(stored);
    arrive.current?.(stored);
  }, [kept.data, place, id]);
  // The field counts as the place's user while it shows; closed before its second is up, it still
  // sends what it held, and the place leaves the outbox once nothing else needs it.
  useEffect(() => {
    const subject = subjectNow.current;
    if (id === undefined || subject === undefined) return;
    const slot = slotFor(subject, place, queryClient);
    slot.users += 1;
    return () => {
      slot.users -= 1;
      flush(slot);
      release(slot);
    };
  }, [id, place, queryClient]);

  // What the page read is kept in step, so the field shown again later opens with what is kept now.
  const remember = (value: string) => {
    if (!subject) return;
    queryClient.setQueryData(listed.queryKey, (was: Listed | undefined) =>
      was
        ? {
            ...was,
            items: [
              ...was.items.filter((u) => u.place !== place),
              ...(value ? [{ ...subject, place, body: value } as (typeof was.items)[number]] : []),
            ],
          }
        : was,
    );
  };
  /** Keeps `value` a second after the last change, or at once when `now`, as a restore is (AU-3). */
  const keep = (value: string, now = false) => {
    setText(value);
    remember(value);
    if (subject)
      change(
        slotFor(subject, place, queryClient),
        { text: value, at: stamp() },
        now ? 0 : UNSENT_DELAY_MS,
      );
  };
  const clear = () => {
    setText("");
    remember("");
    if (subject) change(slotFor(subject, place, queryClient), { text: "", at: stamp() }, 0);
  };
  return { text, keep, clear };
}
