import type { PageDoc } from "@ofrecord/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import { toPageDoc } from "@/lib/page-doc";
import { type PageDetail, SAVE_AFTER_MS } from "@/lib/pages";
import { sameValue } from "@/lib/same-value";
import { say } from "@/lib/toasts";
import type { PageEditorHandle } from "./page-editor";

interface OnPage {
  project_id: string;
  case_id: string;
  page_id: string;
}

/**
 * Where the reader's edits stand: saved as the head, being saved, waiting for typing to stop, held
 * as a suggestion because someone else writes, or turned back by a newer head (`replaced`, whose
 * own change is kept to put back).
 */
export type Writing =
  | { state: "saved" }
  | { state: "waiting" }
  | { state: "saving" }
  | { state: "suggesting" }
  | { state: "suggested" }
  | { state: "replaced"; mine: PageDoc }
  | { state: "failed"; message: string };

const failureOf = (error: unknown, otherwise: string) =>
  error instanceof Error ? error.message : otherwise;

/**
 * Saving a page as it is typed (ADR 0016, section 4; docs/client/pages.md, Pages and
 * references): a revision a moment after typing stops and when focus leaves, from the head the
 * editor shows. While someone else holds the writer's place the edits wait as a suggestion the
 * reader sends; a save the server turns back for a newer head shows the newer text and keeps the
 * reader's own change to put back.
 */
export function usePageWriting(
  at: OnPage,
  page: PageDetail,
  me: string,
  editor: RefObject<PageEditorHandle | null>,
) {
  const queryClient = useQueryClient();
  const [writing, setWriting] = useState<Writing>({ state: "saved" });
  const base = useRef(page.head?.id ?? null);
  const edits = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heldByOther = page.writer_actor_id !== null && page.writer_actor_id !== me;
  const taken = useRef(false);

  const answered = useCallback(
    (detail: PageDetail) => {
      queryClient.setQueryData(keys.page(at.case_id, at.page_id), detail);
      base.current = detail.head?.id ?? null;
    },
    [queryClient, at.case_id, at.page_id],
  );

  // A newer head from someone else reaches the editor only while the reader has nothing unsaved.
  useEffect(() => {
    const head = page.head;
    if (!head || head.id === base.current || dirty.current) return;
    base.current = head.id;
    editor.current?.setDoc(head.content);
  }, [page.head, editor]);

  /**
   * What a save the server did not take becomes: a newer head shown with the reader's change kept
   * to put back, a suggestion while someone else writes, or the failure said.
   */
  const turnedBack = useCallback(
    async (error: unknown, mine: PageDoc) => {
      if (error instanceof ApiError && error.code === "conflict") {
        const newer = await queryClient.fetchQuery({
          queryKey: keys.page(at.case_id, at.page_id),
          queryFn: () => apiFetch("get-page", at),
        });
        dirty.current = false;
        base.current = newer.head?.id ?? null;
        if (newer.head) editor.current?.setDoc(newer.head.content);
        return setWriting({ state: "replaced", mine });
      }
      if (error instanceof ApiError && error.refusal?.code === "page-writer-held") {
        void queryClient.invalidateQueries({ queryKey: keys.page(at.case_id, at.page_id) });
        suggesting.current = true;
        return setWriting({ state: "suggesting" });
      }
      setWriting({ state: "failed", message: failureOf(error, "The page could not be saved.") });
    },
    [at, editor, queryClient],
  );

  // A change held as a suggestion is the reader's to send or discard: no save is tried for it, so
  // the blur a click on Suggest change makes cannot take the button away under the click.
  const suggesting = useRef(false);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    const doc = editor.current?.doc();
    if (!dirty.current || !doc || !base.current || heldByOther || suggesting.current) return;
    const typed = edits.current;
    setWriting({ state: "saving" });
    try {
      answered(
        await apiFetch("save-page-revision", {
          ...at,
          base_revision_id: base.current,
          content: doc,
        }),
      );
      // An edit made while the save was on its way waits for the next.
      dirty.current = edits.current !== typed;
      setWriting({ state: dirty.current ? "waiting" : "saved" });
    } catch (error) {
      await turnedBack(error, doc);
    }
  }, [at, answered, editor, turnedBack, heldByOther]);

  /** Every edit: saved after a pause while the reader writes, held as a suggestion otherwise. */
  const changed = useCallback(
    (doc: PageDoc) => {
      // An update that leaves the text as the head has it, as the editor's own normalising makes on
      // opening, or an edit undone, is no change: nothing saves and no place is taken.
      const head = queryClient.getQueryData<PageDetail>(keys.page(at.case_id, at.page_id))?.head;
      if (head && sameValue(doc, toPageDoc(head.content))) {
        if (dirty.current) {
          dirty.current = false;
          clearTimeout(timer.current);
          setWriting({ state: "saved" });
        }
        return;
      }
      dirty.current = true;
      edits.current += 1;
      if (heldByOther || suggesting.current) {
        suggesting.current = true;
        setWriting({ state: "suggesting" });
        return;
      }
      // The first to type takes the writer's place, which everyone else then sees.
      if (page.writer_actor_id === null && !taken.current) {
        taken.current = true;
        void apiFetch("take-page-writer", at).then(answered, () => {});
      }
      setWriting({ state: "waiting" });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
    },
    [heldByOther, page.writer_actor_id, at, answered, save, queryClient],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  const suggest = useCallback(async () => {
    const doc = editor.current?.doc();
    if (!doc || !base.current) return;
    setWriting({ state: "saving" });
    try {
      await apiFetch("suggest-page-edit", { ...at, base_revision_id: base.current, content: doc });
      dirty.current = false;
      suggesting.current = false;
      if (page.head) editor.current?.setDoc(page.head.content);
      setWriting({ state: "suggested" });
    } catch (error) {
      setWriting({
        state: "failed",
        message: failureOf(error, "The suggestion could not be sent."),
      });
    }
  }, [at, editor, page.head]);

  /** Sets the reader's own change aside, back to the head. */
  const discard = useCallback(() => {
    dirty.current = false;
    suggesting.current = false;
    if (page.head) editor.current?.setDoc(page.head.content);
    setWriting({ state: "saved" });
  }, [editor, page.head]);

  /** Puts the change a newer head turned back into the editor, to save on top of it. */
  const putBack = useCallback(
    (mine: PageDoc) => {
      editor.current?.setDoc(mine);
      changed(mine);
    },
    [editor, changed],
  );

  /** Brings an earlier revision back as the head, a new revision; answers whether it did. */
  const bringBack = useCallback(
    async (revisionId: string): Promise<PageDetail | null> => {
      if (!base.current) return null;
      try {
        const detail = await apiFetch("restore-page-revision", {
          ...at,
          revision_id: revisionId,
          base_revision_id: base.current,
        });
        dirty.current = false;
        answered(detail);
        if (detail.head) editor.current?.setDoc(detail.head.content);
        setWriting({ state: "saved" });
        return detail;
      } catch (error) {
        setWriting({
          state: "failed",
          message: failureOf(error, "The page could not be restored."),
        });
        return null;
      }
    },
    [at, answered, editor],
  );

  /**
   * Restore, as Linear's history restores: a forward edit, said in a toast with Undo, which brings
   * back the revision that was the head.
   */
  const restore = useCallback(
    async (revisionId: string) => {
      const before = base.current;
      const detail = await bringBack(revisionId);
      const number = detail?.head?.restored_from_number;
      if (!detail || !before || number == null) return;
      say(`Restored revision ${number}`, {
        undo: async () => (await bringBack(before)) !== null,
      });
    },
    [bringBack],
  );

  return {
    writing,
    heldByOther,
    changed,
    save,
    suggest,
    discard,
    putBack,
    restore,
    answered,
    isDirty: () => dirty.current,
  };
}
