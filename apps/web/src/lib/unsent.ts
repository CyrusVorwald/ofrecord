import { onlineManager, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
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
  // Read when a page opens; this tab's own typing keeps it current after (`remember`), and
  // `unsent_text.changed` reads it again when another device's save lands.
  refetchOnWindowFocus: false,
});

/**
 * One place's words on their way to the server, as Slack's draft sync sends them: one save at a
 * time and only the newest, each stamped with when it was typed (`client_at`), which the server
 * weighs so a save that lands late never overtakes a newer one, a send's clear included. A save
 * that never reached the server waits for the connection to come back; one waiting or on its way
 * when the page unloads goes with it.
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
  /** The fields showing the place now. */
  users: number;
  /** The client its list is read through, so the place leaves only once no read is out. */
  client: QueryClient | undefined;
}

/**
 * The places shown now or still sending (runtime R2-18). A place leaves once no field shows it,
 * nothing typed there waits, and no read of its list is out. Its `savedAt` goes with it, which is
 * safe: `savedAt` only marks a read that left before the last save was answered as older, and a
 * read out when the place would leave holds it until that read lands, so every read after left
 * after the save and is taken as it is.
 */
const outbox = new Map<string, Outgoing>();
let lastStamp = 0;
/** Strictly later than the last, even within one millisecond. */
const stamp = () => {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
};

const idOf = (subject: UnsentSubject, place: string) => JSON.stringify([subject, place]);

function slotOf(subject: UnsentSubject, place: string): Outgoing {
  const id = idOf(subject, place);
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
      users: 0,
      client: undefined,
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
      release(slot);
    },
    (error: unknown) => {
      slot.sending = false;
      // A refusal is not sent again; words that never arrived are, once connected.
      if (!isTransient(error)) {
        pump(slot);
        return release(slot);
      }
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

/**
 * Lets the place leave the outbox when no field shows it and nothing waits; while a read of its
 * list is out, once that read lands or is removed.
 */
function release(slot: Outgoing) {
  if (slot.users > 0 || busy(slot)) return;
  const id = idOf(slot.subject, slot.place);
  if (outbox.get(id) !== slot) return;
  const queries = slot.client?.getQueryCache();
  const read = queries?.find({ queryKey: unsentList(slot.subject).queryKey, exact: true });
  if (queries && read?.state.fetchStatus === "fetching") {
    // Removed, as signing out clears every read, the read never lands: the place goes now.
    const stop = queries.subscribe((event) => {
      if (event.query !== read) return;
      if (event.type !== "removed" && read.state.fetchStatus === "fetching") return;
      stop();
      release(slot);
    });
    return;
  }
  outbox.delete(id);
}

/** Whether words typed in this tab have not yet reached the server. */
export const unsentWaiting = (): boolean => [...outbox.values()].some(busy);

/** The places the outbox holds: those shown now, and those whose words are still on their way. */
export const outboxPlaces = (): number => outbox.size;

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
  // The page unloading sends what is not yet sent, as a held write is (writes.ts), and sends again
  // what is on its way unanswered: the browser drops an ordinary request as the page goes, so words
  // that had not reached the server would be lost. The same key makes a copy that arrives as well
  // take effect once, and its `client_at` never lets it overtake newer words. These copies share
  // the browser's keepalive budget (about 64 KiB) with the held writes `writes.ts` sends here.
  window.addEventListener("pagehide", () => {
    for (const slot of outbox.values()) {
      if (!busy(slot)) continue;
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
  // The place's slot is looked up when it is used, never held from a render: a field shown again
  // (StrictMode, a remount) may find the slot it last saw already gone from the outbox.
  const id = subject ? idOf(subject, place) : undefined;
  const subjectNow = useRef(subject);
  subjectNow.current = subject;
  // What the server keeps fills the field when it is newer than what was typed here: the first
  // read, or another device's words, which its change on the event stream reads again (Slack's
  // `draft_update`), a send there included.
  const shown = useRef(text);
  shown.current = text;
  // Read as they are now when the read arrives, so a new callback or slot asks nothing again.
  const arrive = useRef(onArrive);
  arrive.current = onArrive;
  useEffect(() => {
    const slot = id === undefined ? undefined : outbox.get(id);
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
    const slot = slotOf(subject, place);
    slot.users += 1;
    slot.client = queryClient;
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
    if (subject) change(slotOf(subject, place), value, now ? 0 : UNSENT_DELAY_MS);
  };
  const clear = () => {
    setText("");
    remember("");
    if (subject) change(slotOf(subject, place), "", 0);
  };
  return { text, keep, clear };
}
