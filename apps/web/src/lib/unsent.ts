import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import { uuidv7 } from "./ids";
import { keys } from "./keys";

// A person's unsent words, kept on the server for them alone (docs/client-architecture.md,
// Unsent words; DECISIONS.md): a comment, a reply, a decision's reason, or a Return's own asks.

/** Where they are written: a case or a record. */
export type UnsentSubject = { case_id: string } | { record_id: string };

/** Saved this long after typing stops, as Slack saves a draft (`draftDelay` 1000). */
export const UNSENT_DELAY_MS = 1000;

/** The caller's unsent words on a case or a record, read when its page opens. */
export const unsentList = (subject: UnsentSubject) => ({
  queryKey: keys.lists("unsent", subject),
  queryFn: () => apiFetch("list-unsent-texts", subject),
  // Read when a page opens; this tab's own typing keeps it current after (`remember`), so a read
  // again before a save lands cannot bring back what was just sent.
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
});

const save = (subject: UnsentSubject, place: string, body: string) =>
  apiFetch("save-unsent-text", { ...subject, place, body }, { idempotencyKey: uuidv7() }).catch(
    // The tab still holds them; the next change sends them again.
    () => undefined,
  );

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
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const touched = useRef(text !== "");
  const kept = useQuery({ ...listed, enabled: subject !== undefined });
  const stored = bodyIn(kept.data);
  useEffect(() => {
    if (!stored || touched.current) return;
    touched.current = true;
    setText(stored);
    onArrive?.(stored);
  }, [stored]);
  // A field closed before its second is up still sends what it held.
  const pending = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      pending.current?.();
    },
    [],
  );

  // What the page read is kept in step, so the field shown again later opens with what is kept now.
  const remember = (value: string) => {
    if (!subject) return;
    queryClient.setQueryData(listed.queryKey, (was: Listed | undefined) =>
      was
        ? {
            items: [
              ...was.items.filter((u) => u.place !== place),
              ...(value ? [{ ...subject, place, body: value } as (typeof was.items)[number]] : []),
            ],
          }
        : was,
    );
  };
  const keep = (value: string) => {
    touched.current = true;
    setText(value);
    remember(value);
    if (!subject) return;
    clearTimeout(timer.current);
    const send = () => {
      pending.current = undefined;
      void save(subject, place, value);
    };
    pending.current = send;
    timer.current = setTimeout(send, UNSENT_DELAY_MS);
  };
  const clear = () => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setText("");
    remember("");
    if (subject) void save(subject, place, "");
  };
  return { text, keep, clear };
}
