import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch, isTransient } from "./api";
import { uuidv7 } from "./ids";
import { keys } from "./keys";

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
  // Read when a page opens; this tab's own typing keeps it current after (`remember`), so a read
  // again before a save lands cannot bring back what was just sent.
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
});

/**
 * One place's words on their way to the server, as Slack's draft sync sends them: one save at a
 * time and only the newest, each stamped with when it was typed (`client_at`), which the server
 * weighs so a save that lands late never overtakes a newer one, a send's clear included. A save
 * that never reached the server waits for the connection to come back; one waiting when the page
 * unloads goes with it.
 */
interface Outgoing {
  subject: UnsentSubject;
  place: string;
  body: string;
  /** When the newest words were typed, in this tab's order. */
  at: number;
  /** The newest words' idempotency key, the same each time they are sent again. */
  key: string;
  /** The second after typing, before the newest words are sent. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The newest words are not sent yet. */
  waiting: boolean;
  sending: boolean;
  /** When the server last answered a save from this tab. */
  savedAt: number;
}

const outbox = new Map<string, Outgoing>();
let lastStamp = 0;
/** Strictly later than the last, even within one millisecond. */
const stamp = () => {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
};

function slotOf(subject: UnsentSubject, place: string): Outgoing {
  const id = JSON.stringify([subject, place]);
  let slot = outbox.get(id);
  if (!slot) {
    slot = {
      subject,
      place,
      body: "",
      at: 0,
      key: "",
      timer: undefined,
      waiting: false,
      sending: false,
      savedAt: 0,
    };
    outbox.set(id, slot);
  }
  return slot;
}

const inputOf = (slot: Outgoing) => ({
  ...slot.subject,
  place: slot.place,
  body: slot.body,
  client_at: new Date(slot.at).toISOString(),
});

function pump(slot: Outgoing) {
  if (slot.sending || !slot.waiting || !onlineManager.isOnline()) return;
  slot.sending = true;
  slot.waiting = false;
  const at = slot.at;
  apiFetch("save-unsent-text", inputOf(slot), { idempotencyKey: slot.key }).then(
    () => {
      slot.sending = false;
      slot.savedAt = Date.now();
      pump(slot);
    },
    (error: unknown) => {
      slot.sending = false;
      // A refusal is not sent again; words that never arrived are, once connected.
      if (!isTransient(error)) return pump(slot);
      if (slot.at === at) slot.waiting = true;
    },
  );
}

/** The newest words at a place, sent after `delay` or at once. */
function change(slot: Outgoing, body: string, delay: number) {
  clearTimeout(slot.timer);
  slot.timer = undefined;
  slot.body = body;
  slot.at = stamp();
  slot.key = uuidv7();
  const send = () => {
    slot.timer = undefined;
    slot.waiting = true;
    pump(slot);
  };
  if (delay > 0) slot.timer = setTimeout(send, delay);
  else send();
}

/** Words typed here and not yet answered by the server. */
const busy = (slot: Outgoing) => slot.timer !== undefined || slot.waiting || slot.sending;

/** Whether words typed in this tab have not yet reached the server. */
export const unsentWaiting = (): boolean => [...outbox.values()].some(busy);

/**
 * Whether a read of the place shows another device's newer words, to fill the field with: nothing
 * typed here waits to be answered, and the read left after the last save here was answered, so it
 * holds that save or something newer. A read with no time, set by hand, is taken as it is.
 */
const newerElsewhere = (slot: Outgoing | undefined, readAt: number | undefined) =>
  slot === undefined || (!busy(slot) && (readAt ?? Number.POSITIVE_INFINITY) > slot.savedAt);

/** Sends at once what the second after typing still holds. */
function flush(slot: Outgoing) {
  if (slot.timer === undefined) return;
  clearTimeout(slot.timer);
  slot.timer = undefined;
  slot.waiting = true;
  pump(slot);
}

if (typeof window !== "undefined") {
  onlineManager.subscribe((online) => {
    if (online) for (const slot of outbox.values()) pump(slot);
  });
  // The page unloading sends what is not yet sent, as a held write is (writes.ts).
  window.addEventListener("pagehide", () => {
    for (const slot of outbox.values()) {
      if (slot.timer === undefined && !slot.waiting) continue;
      clearTimeout(slot.timer);
      slot.timer = undefined;
      slot.waiting = false;
      apiFetch("save-unsent-text", inputOf(slot), {
        idempotencyKey: slot.key,
        keepalive: true,
      }).catch(() => undefined);
    }
  });
}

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
  const slot = subject ? slotOf(subject, place) : undefined;
  // What the server keeps fills the field when it is newer than what was typed here: the first
  // read, or another device's words, which its change on the event stream reads again (Slack's
  // `draft_update`), a send there included.
  const shown = useRef(text);
  shown.current = text;
  // Read as they are now when the read arrives, so a new callback or slot asks nothing again.
  const arrive = useRef(onArrive);
  arrive.current = onArrive;
  const slotNow = useRef(slot);
  slotNow.current = slot;
  useEffect(() => {
    if (!kept.data || !newerElsewhere(slotNow.current, kept.data.readAt)) return;
    const stored = kept.data.items.find((u) => u.place === place)?.body ?? "";
    if (stored === shown.current) return;
    setText(stored);
    arrive.current?.(stored);
  }, [kept.data, place]);
  // A field closed before its second is up still sends what it held.
  useEffect(() => () => slot && flush(slot), [slot]);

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
    if (slot) change(slot, value, now ? 0 : UNSENT_DELAY_MS);
  };
  const clear = () => {
    setText("");
    remember("");
    if (slot) change(slot, "", 0);
  };
  return { text, keep, clear };
}
