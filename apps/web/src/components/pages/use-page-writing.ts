import type { PageDoc } from "@ofrecord/schemas";
import { onlineManager, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import {
  busy,
  change,
  drop,
  type Entry,
  flush,
  newest,
  release,
  type Slot,
  type SlotOptions,
  settled,
  slotIfAny,
  slotOf,
} from "@/lib/outbox";
import { toPageDoc, withHeadBlocks } from "@/lib/page-doc";
import { type PageDetail, SAVE_AFTER_MS } from "@/lib/pages";
import { sameValue } from "@/lib/same-value";
import { say } from "@/lib/toasts";
import { refusedSentence, useShown, useWrite } from "@/lib/writes";
import type { PageEditorHandle } from "./page-editor";

interface OnPage {
  project_id: string;
  case_id: string;
  page_id: string;
}

type Head = NonNullable<PageDetail["head"]>;

/**
 * Where the reader's edits stand: saved as the head, being saved, waiting for typing to stop or
 * for the connection, held as a suggestion because someone else writes, turned back by a newer
 * head (`replaced`, whose own change is kept to put back with the revision it was written on,
 * `base`), or failed, said with `what` and the server's sentence and reference, while a save goes
 * on being tried.
 */
export type Writing =
  | { state: "saved" }
  | { state: "waiting" }
  | { state: "saving" }
  | { state: "suggesting" }
  | { state: "suggested" }
  | { state: "replaced"; mine: PageDoc; base: string }
  | { state: "failed"; what: string; error: unknown };

/**
 * A put-back the server refused because both changed one block: the reader's change, the revision
 * it was written on, and why; `rest` once the rest of it is back, the head's version of those
 * blocks kept until the reader takes theirs with Use mine.
 */
export interface Clash {
  mine: PageDoc;
  base: string;
  error: unknown;
  rest: boolean;
}

/**
 * What a page's text is pinned to as it is first sent: the head it was written on, and `merge`
 * for a change put back on the earlier revision it was written on.
 */
interface Pinned {
  base: string;
  merge?: true;
}
type PageSlot = Slot<PageDoc, Pinned, PageDetail>;
type PageEntry = Entry<PageDoc, Pinned>;
type PageSlotOptions = SlotOptions<PageDoc, Pinned, PageDetail>;

/**
 * Each page's base, the head its last answer named: kept beside its outbox slot, so a save that
 * lands after the page closed still moves it, and the page opened again goes on from it.
 */
const bases = new Map<string, string | null>();

/**
 * Each page's change a save turned back after the page closed, because someone saved first, with
 * the revision it was written on: kept beside its base, so the page opened again in this tab shows
 * the newer text with the notice and Put my change back (IN-2). A reload or a closed tab loses it
 * with no question, since the leave guard counts only the outbox's slots.
 */
const keptAfterClose = new Map<string, { mine: PageDoc; base: string }>();

/** Forgets every kept change, so no test opens on another's. */
export function clearKeptAfterClose() {
  keptAfterClose.clear();
}

const slotIdOf = (pageId: string) => `page:${pageId}`;

const NOT_SAVED = "The page could not be saved.";

/** A save refused because someone saved first: a newer head, or a put-back's block both changed. */
const savedFirst = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "conflict" || error.refusal?.code === "page-merge-conflict");

/**
 * Saving a page as it is typed (ADR 0016, section 4; docs/client/pages.md, Pages and
 * references): a revision a moment after typing stops, when focus leaves, and when the page
 * closes, through the outbox (`lib/outbox.ts`), one at a time, a save whose answer was lost sent
 * again under its key before anything newer. Offline the text waits, and the page opened again in
 * the tab opens with it (`opening`). While someone else holds the writer's place the edits wait as
 * a suggestion the reader sends; a save the server turns back for a newer head shows the newer
 * text and keeps the reader's own change to put back, and once the page has closed keeps it for
 * the page opened again.
 */
export function usePageWriting(
  at: OnPage,
  page: PageDetail,
  me: string,
  editor: RefObject<PageEditorHandle | null>,
  /** Opens this page again, which the toast after close offers as Open page; none without a route. */
  open?: () => void,
) {
  const queryClient = useQueryClient();
  const id = slotIdOf(at.page_id);
  const pageKey = keys.page(at.case_id, at.page_id);
  const shown = useShown();
  // A page whose text still waits in this tab (typed offline, or a save not yet answered) opens
  // with it, as a field opens with the unsent words this tab typed.
  const [opening] = useState<PageDoc | null>(() => {
    const was = slotIfAny<PageDoc, Pinned, PageDetail>(id);
    return was && busy(was) ? (newest(was) ?? null) : null;
  });
  // A change turned back after the page closed opens as the notice, unless newer text waits.
  const [writing, setWriting] = useState<Writing>(() => {
    if (opening) return { state: "waiting" };
    const kept = keptAfterClose.get(id);
    return kept ? { state: "replaced", ...kept } : { state: "saved" };
  });
  const now = useRef(writing);
  const firstHead = useRef(page.head?.id ?? null);
  const heldByOther = page.writer_actor_id !== null && page.writer_actor_id !== me;
  const taken = useRef(false);
  // A change held as a suggestion is the reader's to send or discard: no save is tried for it, so
  // the blur a click on Suggest change makes cannot take the button away under the click.
  const suggesting = useRef(false);
  const take = useWrite("take-page-writer", { invalidates: [] });
  const suggestWrite = useWrite("suggest-page-edit", { invalidates: [] });
  const restoreWrite = useWrite("restore-page-revision", { invalidates: [] });

  const answered = useCallback(
    (detail: PageDetail) => {
      queryClient.setQueryData(pageKey, detail);
      bases.set(id, detail.head?.id ?? null);
    },
    [queryClient, pageKey, id],
  );

  /** The newer head a conflict names, read into the cache. */
  const readNewer = useCallback(
    () =>
      queryClient.fetchQuery({
        queryKey: pageKey,
        queryFn: () => apiFetch("get-page", at),
        // Read now: the cache's copy is the head the save was turned back from.
        staleTime: 0,
      }),
    [at, queryClient, pageKey],
  );

  /** The newer head a conflict names, read and put in the editor as the base. */
  const showNewer = useCallback(async () => {
    const newer = await readNewer();
    bases.set(id, newer.head?.id ?? null);
    if (newer.head) editor.current?.setDoc(newer.head.content);
  }, [editor, readNewer, id]);

  // A put-back on its way (the editor reads only meanwhile), and the clash one was refused for.
  const putting = useRef<{ mine: PageDoc; rest: boolean } | null>(null);
  const [puttingBack, setPuttingBack] = useState(false);
  const [clash, setClash] = useState<Clash | null>(null);
  const clashNow = useRef(clash);

  /** The put-back that just landed or was refused, no longer on its way. */
  const landed = useCallback(() => {
    const put = putting.current;
    putting.current = null;
    setPuttingBack(false);
    return put;
  }, []);

  /**
   * A put-back merged onto the head: the editor takes the merged page, so the next keystroke edits
   * it and cannot take the other writer's blocks back out. Once the rest of a clash is back, the
   * blocks both changed stay listed for Use mine.
   */
  const mergedIn = useCallback(
    (detail: PageDetail) => {
      const put = landed();
      if (detail.head) editor.current?.setDoc(detail.head.content);
      if (!shown.current) return;
      const was = clashNow.current;
      setClash(put?.rest && was ? { ...was, rest: true } : null);
      setWriting({ state: "saved" });
    },
    [editor, landed, shown],
  );

  /**
   * The reader's change a refused save leaves to keep, the slot's newest dropped: for a put-back,
   * the change the reader had, not the copy with the head's blocks in it.
   */
  const keptChange = useCallback(
    (entry: PageEntry): PageDoc => {
      const slot = slotIfAny<PageDoc, Pinned, PageDetail>(id);
      const put = entry.pinned.merge ? landed() : null;
      const mine = put?.mine ?? (slot && newest(slot)) ?? entry.body;
      if (slot) drop(slot);
      return mine;
    },
    [id, landed],
  );

  /**
   * What a save the server did not take becomes: a newer head shown with the reader's newest
   * change kept to put back, a suggestion while someone else writes, or the failure said. Once the
   * page has closed, a change turned back because someone saved first is kept for the page opened
   * again, the newer head read for it now, and said in a toast that names the page; any other
   * refusal is the server's sentence in a toast (client-architecture.md, Toasts and undo). The
   * toast offers Open page, straight to the page, where `open` is given.
   */
  const title = page.title;
  const reopen = useMemo(() => (open ? { action: { label: "Open page", run: open } } : {}), [open]);
  const turnedBack = useCallback(
    async (error: unknown, entry: PageEntry) => {
      const mine = keptChange(entry);
      const base = entry.pinned.base;
      if (!shown.current) {
        if (!savedFirst(error)) return say(refusedSentence(error));
        keptAfterClose.set(id, { mine, base });
        // The page opened again reads it anyway, so a failed read says nothing; a page gone or no
        // longer readable keeps nothing to open.
        readNewer().catch((failed) => {
          if (failed instanceof ApiError && (failed.status === 403 || failed.status === 404))
            keptAfterClose.delete(id);
        });
        return say(
          `Someone saved ${title} before your change. Open it to put your change back.`,
          reopen,
        );
      }
      if (error instanceof ApiError && error.refusal?.code === "page-merge-conflict") {
        await showNewer();
        setClash({ mine, base, error, rest: false });
        return setWriting({ state: "saved" });
      }
      if (error instanceof ApiError && error.code === "conflict") {
        await showNewer();
        return setWriting({ state: "replaced", mine, base });
      }
      if (error instanceof ApiError && error.refusal?.code === "page-writer-held") {
        void queryClient.invalidateQueries({ queryKey: pageKey });
        suggesting.current = true;
        return setWriting({ state: "suggesting" });
      }
      setWriting({ state: "failed", what: NOT_SAVED, error });
    },
    [queryClient, pageKey, shown, showNewer, readNewer, keptChange, id, title, reopen],
  );

  // The slot's callbacks read this page's latest, and once it has closed, its last.
  const handlers = useRef<Omit<PageSlotOptions, "send" | "pin" | "ordered">>({});
  useLayoutEffect(() => {
    now.current = writing;
    clashNow.current = clash;
    handlers.current = {
      // While a turned-back change waits to be put back, its notice stays as the reader types.
      sent: () => {
        if (shown.current && now.current.state !== "replaced") setWriting({ state: "saving" });
      },
      answered: (detail, entry) => {
        answered(detail);
        if (entry.pinned.merge) return mergedIn(detail);
        const slot = slotIfAny<PageDoc, Pinned, PageDetail>(id);
        if (shown.current && now.current.state !== "replaced")
          setWriting({ state: slot && busy(slot) ? "waiting" : "saved" });
      },
      failing: (error) => {
        if (error === null || !shown.current) return;
        // Offline it is "Not saved yet" until the connection is back; online the failure is
        // said with its reference while the outbox tries again.
        setWriting(
          onlineManager.isOnline()
            ? { state: "failed", what: NOT_SAVED, error }
            : { state: "waiting" },
        );
      },
      refused: (error, entry) => void turnedBack(error, entry),
    };
  });
  const [options] = useState<PageSlotOptions>(() => ({
    ordered: true,
    pin: () => ({ base: bases.get(id) ?? "" }),
    send: (entry, sending) =>
      apiFetch(
        "save-page-revision",
        {
          ...at,
          base_revision_id: entry.pinned.base,
          content: entry.body,
          ...(entry.pinned.merge && { merge: true as const }),
        },
        { idempotencyKey: entry.key, ...sending },
      ),
    sent: (entry) => handlers.current.sent?.(entry),
    answered: (detail, entry) => handlers.current.answered?.(detail, entry),
    failing: (error) => handlers.current.failing?.(error),
    refused: (error, entry) => handlers.current.refused?.(error, entry),
    // Opened again later, the page reads its base from its head once more.
    left: () => bases.delete(id),
  }));
  const slotNow = useCallback((): PageSlot => slotOf(id, options), [id, options]);

  // The page counts as its slot's user while it shows; closed inside the pause after typing, it
  // still sends what it held, and the slot leaves the outbox once it is answered.
  useEffect(() => {
    const slot = slotNow();
    if (!busy(slot)) bases.set(id, firstHead.current);
    // A kept change shows once, as this page opened with it.
    keptAfterClose.delete(id);
    slot.users += 1;
    return () => {
      slot.users -= 1;
      flush(slot);
      release(slot);
    };
  }, [id, slotNow]);

  // A newer head from someone else reaches the editor only while the reader has nothing unsaved.
  useEffect(() => {
    const head = page.head;
    const slot = slotIfAny<PageDoc, Pinned, PageDetail>(id);
    if (!head || head.id === bases.get(id) || (slot && busy(slot)) || suggesting.current) return;
    bases.set(id, head.id);
    editor.current?.setDoc(head.content);
  }, [page.head, editor, id]);

  /**
   * Sends what waits at once and answers the head that then holds the editor's text, or null when
   * none does: turned back, held as a suggestion, refused, or failed (the outbox goes on trying).
   * A save already on its way is joined, never sent twice.
   */
  const save = useCallback(async (): Promise<Head | null> => {
    const slot = slotIfAny<PageDoc, Pinned, PageDetail>(id);
    if (!slot || !busy(slot)) {
      const state = now.current.state;
      if (suggesting.current || state === "replaced" || state === "failed") return null;
      return queryClient.getQueryData<PageDetail>(pageKey)?.head ?? null;
    }
    flush(slot);
    return (await settled(slot))?.head ?? null;
  }, [id, queryClient, pageKey]);

  /** Every edit: saved after a pause while the reader writes, held as a suggestion otherwise. */
  const changed = useCallback(
    (doc: PageDoc) => {
      const slot = slotNow();
      // An update that leaves the text as the head has it, as the editor's own normalising makes on
      // opening, or an edit undone, is no change: nothing saves and no place is taken.
      const head = queryClient.getQueryData<PageDetail>(pageKey)?.head;
      if (head && sameValue(doc, toPageDoc(head.content)) && !slot.out && !slot.sending) {
        if (busy(slot)) {
          drop(slot);
          setWriting({ state: "saved" });
        }
        return;
      }
      if (heldByOther || suggesting.current) {
        suggesting.current = true;
        setWriting({ state: "suggesting" });
        return;
      }
      // The first to type takes the writer's place, which everyone else then sees. A refused take
      // says nothing of its own: the next save's refusal (`page-writer-held`) makes it a suggestion.
      if (page.writer_actor_id === null && !taken.current) {
        taken.current = true;
        take.mutate(at, {
          onSuccess: (detail) => {
            // The slot as it is, never made again: a page closed meanwhile has let its slot go.
            const held = slotIfAny<PageDoc, Pinned, PageDetail>(id);
            if (!held || !busy(held)) answered(detail);
          },
        });
      }
      if (now.current.state !== "replaced") setWriting({ state: "waiting" });
      change(slot, doc, SAVE_AFTER_MS);
    },
    [heldByOther, page.writer_actor_id, at, answered, slotNow, queryClient, pageKey, take, id],
  );

  const suggest = useCallback(async () => {
    const doc = editor.current?.doc();
    const base = bases.get(id);
    if (!doc || !base) return;
    setWriting({ state: "saving" });
    try {
      await suggestWrite.mutateAsync({ ...at, base_revision_id: base, content: doc });
      suggesting.current = false;
      if (page.head) editor.current?.setDoc(page.head.content);
      setWriting({ state: "suggested" });
    } catch (error) {
      setWriting({ state: "failed", what: "The suggestion could not be sent.", error });
    }
  }, [at, editor, page.head, id, suggestWrite]);

  /** Sets the reader's own change aside, back to the head. */
  const discard = useCallback(() => {
    suggesting.current = false;
    const slot = slotIfAny<PageDoc, Pinned, PageDetail>(id);
    if (slot) drop(slot);
    if (page.head) editor.current?.setDoc(page.head.content);
    setWriting({ state: "saved" });
  }, [editor, page.head, id]);

  /**
   * Sends a turned-back change as a merge on the revision it was written on, once what the reader
   * typed on the newer head is saved, so that text is in the head the merge lands on. The editor
   * stays on the head and reads only until the answer, whose merged page it then takes.
   */
  const putBackWrite = useMutation({
    networkMode: "always",
    mutationFn: async (put: {
      build: () => PageDoc;
      mine: PageDoc;
      base: string;
      rest: boolean;
    }) => {
      const slot = slotNow();
      if (busy(slot)) {
        flush(slot);
        if (!(await settled(slot))) return null;
      }
      putting.current = { mine: put.mine, rest: put.rest };
      setPuttingBack(true);
      change(slot, put.build(), 0, { base: put.base, merge: true });
      return settled(slot);
    },
  });

  /** Put my change back: the reader's change merged onto the newer head, block by block. */
  const putBack = useCallback(() => {
    const was = now.current;
    if (was.state !== "replaced") return;
    putBackWrite.mutate({ build: () => was.mine, mine: was.mine, base: was.base, rest: false });
  }, [putBackWrite]);

  /**
   * Put back the rest: the reader's change again, each block in `conflicts` as the head has it
   * when it is sent, which the merge takes as no clash, so the rest of the change lands.
   */
  const putBackRest = useCallback(
    (conflicts: string[]) => {
      const was = clashNow.current;
      if (!was) return;
      const build = () => {
        const head = queryClient.getQueryData<PageDetail>(pageKey)?.head?.content;
        return head ? withHeadBlocks(was.mine, head, conflicts) : was.mine;
      };
      putBackWrite.mutate({ build, mine: was.mine, base: was.base, rest: true });
    },
    [putBackWrite, queryClient, pageKey],
  );

  /** Use mine: one block both changed, the reader's version put in the editor and saved. */
  const takeMine = useCallback(
    (blockId: string) => {
      const was = clashNow.current;
      const doc = editor.current?.doc();
      // While a put-back is out, the editor's page is the one before the merge: kept now, it would
      // be saved over the merge once it lands.
      if (!was || !doc || putting.current) return;
      const next = withHeadBlocks(doc, was.mine, [blockId]);
      editor.current?.setDoc(next);
      changed(next);
    },
    [editor, changed],
  );

  /**
   * Brings an earlier revision back as the head, a new revision, once what waits is saved, on the
   * head that save answered; answers the restored page and the head it replaced, or null.
   */
  const bringBack = useCallback(
    async (
      revisionId: string,
      refused?: (error: unknown) => void,
    ): Promise<{ detail: PageDetail; was: string } | null> => {
      const head = await save();
      if (!head) return null;
      try {
        const detail = await restoreWrite.mutateAsync({
          ...at,
          revision_id: revisionId,
          base_revision_id: head.id,
        });
        answered(detail);
        if (detail.head) editor.current?.setDoc(detail.head.content);
        setWriting({ state: "saved" });
        return { detail, was: head.id };
      } catch (error) {
        // Said under Restore (`restoring`), or for an Undo, whose control is a toast, in a toast.
        refused?.(error);
        return null;
      }
    },
    [at, answered, editor, save, restoreWrite],
  );

  /**
   * Restore, as Linear's history restores: a forward edit, said in a toast with Undo, which brings
   * back the revision that was the head.
   */
  const restore = useCallback(
    async (revisionId: string) => {
      const restored = await bringBack(revisionId);
      const number = restored?.detail.head?.restored_from_number;
      if (!restored || number == null) return;
      say(`Restored revision ${number}`, {
        undo: async () =>
          (await bringBack(restored.was, (error) => say(refusedSentence(error)))) !== null,
      });
    },
    [bringBack],
  );

  return {
    writing,
    heldByOther,
    /** The text the editor opens with when this tab's own still waits to be saved. */
    opening,
    changed,
    save,
    suggest,
    discard,
    putBack,
    putBackRest,
    takeMine,
    /** Put my change back's write, whose "Sending" the notice shows; the editor reads only meanwhile. */
    puttingBack: { isPending: putBackWrite.isPending || puttingBack },
    /** A put-back refused because both changed a block, until the reader is done with it. */
    clash,
    closeClash: () => setClash(null),
    restore,
    answered,
    /** Restore's write, whose "Sending" and refusal Restore shows. */
    restoring: restoreWrite,
    isDirty: () => {
      const slot = slotIfAny(id);
      return suggesting.current || (slot !== undefined && busy(slot));
    },
  };
}
