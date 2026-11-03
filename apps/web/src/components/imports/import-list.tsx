import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type InfiniteData,
  type QueryKey,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage, Pending } from "@/components/error-message";
import { RelativeTime, rowStandard } from "@/components/list-rows";
import { ShowMore } from "@/components/show-more";
import { useNow } from "@/hooks/use-now";
import { followImport } from "@/lib/import-toast";
import {
  type ImportJob,
  type ImportSummary,
  importList,
  importOptions,
  importSummary,
  mayUndo,
  type RowCounts,
  undoAsks,
  undoConsequence,
} from "@/lib/imports";
import { keys } from "@/lib/keys";
import { useHeld } from "@/lib/pending";
import { mayUndoImport, useSession } from "@/lib/session";
import { say } from "@/lib/toasts";
import { sendWrite, useWrite } from "@/lib/writes";

type Names = { one: string; many: string };

/** What an import's Undo reads again: every import, and the records it may have changed. */
const undoReads = { invalidates: [keys.lists("imports"), keys.lists("records")] };

/**
 * Whether an import may still be undone, drawn again the moment its day ends rather than at the
 * next minute's tick (review N8).
 */
export function useUndoOpen(
  job: Pick<
    ImportJob,
    "status" | "undo_until" | "undoing_at" | "created_by_actor_id" | "project_id"
  >,
): boolean {
  const session = useSession();
  const now = useNow();
  const [, ended] = useState(0);
  const until = job.undo_until ? new Date(job.undo_until).getTime() : 0;
  useEffect(() => {
    const left = until - Date.now();
    if (job.status !== "applied" || left <= 0 || left > 2 ** 31 - 1) return;
    const timer = setTimeout(() => ended((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [until, job.status]);
  // Offered only to whoever may undo it, its importer or an administrator (C14).
  return mayUndoImport(session, job) && mayUndo(job, new Date(Math.max(now.getTime(), Date.now())));
}

/**
 * An import's Undo (records-lists RL-6): a compensating write, server-confirmed, so its button reads
 * pending until the answer and nothing is painted first (interaction standard FB-2); one that
 * changes more than 15 records asks first with what it does, focus on Cancel (FB-4), and says the
 * person confirmed it, which the server holds it to (S6). Its refusal shows under it in the server's
 * words. Once done the button goes, so focus moves to `returnFocusTo` (S5).
 */
export function UndoImport({
  id,
  returnFocusTo,
  importId,
  counts,
  names,
  onUndone,
  open,
}: {
  /** The button's id, which the palette's Undo presses and focus returns to. */
  id?: string;
  /** What takes focus once the Undo is done and its button gone: the row's link, the page's status. */
  returnFocusTo: string;
  importId: string;
  counts: RowCounts | null;
  names: Names;
  onUndone?: (undone: ImportJob) => void;
  /** The import's page, which a toast following an Undo in the background opens (eow-c C10). */
  open: () => void;
}) {
  const queryClient = useQueryClient();
  const undo = useWrite("undo-import", undoReads);
  const [asking, setAsking] = useState(false);
  const buttonId = id ?? `undo-${importId}`;
  // Once done, the import reads undone and this control goes: focus, left on nothing, moves to
  // what the page names (review S5).
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        const left = document.activeElement;
        if (!left || left === document.body) document.getElementById(returnFocusTo)?.focus();
      });
    },
    [returnFocusTo],
  );
  const send = (confirm: boolean) =>
    undo.mutate(
      { import_id: importId, ...(confirm ? { confirm: true } : {}) },
      {
        onSuccess: (undone) => {
          setAsking(false);
          onUndone?.(undone);
          // A large Undo is made in the background, followed in a toast as a large apply is.
          if (undone.undoing_at) followImport(queryClient, undone, names, open, "undo");
        },
      },
    );
  const button = (
    <CommandButton
      id={buttonId}
      size="sm"
      variant="outline"
      touch
      write={{ isPending: undo.isPending && !asking }}
      onClick={() => (undoAsks(counts) ? setAsking(true) : send(false))}
    >
      Undo import
    </CommandButton>
  );
  return (
    <div className="flex flex-col items-start gap-1">
      {button}
      {undoAsks(counts) && counts && (
        <ConfirmDialog
          open={asking}
          title="Undo this import?"
          text={undoConsequence(counts, names)}
          action="Undo import"
          pending={undo.isPending}
          error={undo.error}
          finalFocus={() =>
            document.getElementById(buttonId) ?? document.getElementById(returnFocusTo)
          }
          onConfirm={() => send(true)}
          onCancel={() => setAsking(false)}
        />
      )}
      {undo.error && !asking && <ErrorMessage error={undo.error} />}
    </div>
  );
}

/**
 * An object's imports, newest first (records-lists RL-6), as Attio's and Pipedrive's import history
 * list them: each file with what it did, who and when, and Undo while its day lasts, so an import
 * is undone after leaving its page. A draft is listed too, so one left at its mapping is found again.
 */
export function ImportList({
  objectId,
  names,
  params,
  heading = "shown",
}: {
  objectId: string;
  names: Names;
  params: { projectSlug: string; objectSlug: string };
  /** Under the Imports tab, which names the list, its heading is for assistive technology alone. */
  heading?: "shown" | "sr-only";
}) {
  const id = useId();
  const listed = importList.infiniteListOptions({ object_id: objectId });
  const query = useInfiniteQuery(listed);
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const held = useHeld(query.data);
  // Once a row goes, focus moves to the row after it, else the list's heading (review S5).
  const focusAfter = (gone: string) => {
    const at = items.findIndex((i) => i.id === gone);
    const next = items[at + 1] ?? items[at - 1];
    requestAnimationFrame(() =>
      (next ? document.getElementById(linkId(next.id)) : document.getElementById(id))?.focus(),
    );
  };
  return (
    <section
      aria-labelledby={id}
      className={cn("flex min-w-0 flex-col", heading === "shown" ? "gap-2" : "-mt-2")}
    >
      <h2
        id={id}
        tabIndex={-1}
        className={cn("outline-none", heading === "sr-only" ? "sr-only" : "font-medium")}
      >
        Past imports
      </h2>
      {!held ? (
        <Pending error={query.error} what="imports" lines={3} rows="two" />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No {names.many.toLowerCase()} have been imported yet.
        </p>
      ) : (
        <>
          {/* Under the tabs, whose own rule heads it, the list draws no second one; no rule
           * between rows, which would make each a pixel over the row standard (VS-1a). */}
          <ul
            aria-label="Imports"
            className={cn("flex flex-col border-b", heading === "shown" && "border-t")}
          >
            {items.map((item) => (
              <ImportListRow
                key={item.id}
                item={item}
                names={names}
                params={params}
                listKey={listed.queryKey}
                onGone={() => focusAfter(item.id)}
              />
            ))}
          </ul>
          <ShowMore pages={query} />
        </>
      )}
    </section>
  );
}

/** A row's file link, which focus returns to after its Undo. */
const linkId = (importId: string) => `import-${importId}`;

function ImportListRow({
  item,
  names,
  params,
  listKey,
  onGone,
}: {
  item: ImportSummary;
  names: Names;
  params: { projectSlug: string; objectSlug: string };
  listKey: QueryKey;
  onGone: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const reader = useSession().actor.id;
  const open = useUndoOpen(item);
  const by = item.undone_by_actor_id ?? item.applied_by_actor_id ?? item.created_by_actor_id;
  const at = item.undone_at ?? item.applied_at ?? item.created_at;
  return (
    <li className={`flex flex-col gap-x-4 md:flex-row md:items-center ${rowStandard.two}`}>
      <div className="min-w-0 md:flex-1">
        <Link
          id={linkId(item.id)}
          to="/projects/$projectSlug/objects/$objectSlug/imports/$importId"
          params={{ ...params, importId: item.id }}
          data-row-title
          className={`block truncate underline-offset-4 hover:underline ${rowStandard.title}`}
        >
          {item.file_name}
        </Link>
        <p className={rowStandard.meta}>
          {importSummary(item)} · <ActorName id={by} /> <RelativeTime at={at} />
        </p>
      </div>
      {open && (
        <UndoImport
          importId={item.id}
          returnFocusTo={linkId(item.id)}
          counts={item.counts}
          names={names}
          onUndone={(undone) => queryClient.setQueryData(importOptions(item.id).queryKey, undone)}
          open={() =>
            void navigate({
              to: "/projects/$projectSlug/objects/$objectSlug/imports/$importId",
              params: { ...params, importId: item.id },
            })
          }
        />
      )}
      {/* A draft is its importer's own: no one else is offered its Discard (review R2-S2). */}
      {item.status === "draft" && item.created_by_actor_id === reader && (
        <DiscardDraft item={item} listKey={listKey} onGone={onGone} />
      )}
    </li>
  );
}

/**
 * A draft set aside (owner, 28 October): soft, so its row leaves at once and the toast's Undo
 * brings it back (`restore-import`), as a comment's delete does; in the place Undo takes on an
 * applied import's row, so nothing moves. Refused, the row comes back and the toast says why.
 */
function DiscardDraft({
  item,
  listKey,
  onGone,
}: {
  item: ImportSummary;
  listKey: QueryKey;
  onGone: () => void;
}) {
  const queryClient = useQueryClient();
  const discard = async () => {
    onGone();
    queryClient.setQueryData<InfiniteData<{ items: ImportSummary[] }>>(listKey, (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((p) => ({
              ...p,
              items: p.items.filter((i) => i.id !== item.id),
            })),
          }
        : data,
    );
    try {
      await sendWrite(queryClient, "discard-import", { import_id: item.id }, undoReads);
      say(`Discarded ${item.file_name}`, {
        undo: async () => {
          try {
            await sendWrite(queryClient, "restore-import", { import_id: item.id }, undoReads);
            return true;
          } catch (error) {
            say(error instanceof Error ? error.message : "The import could not be restored.");
            return false;
          }
        },
      });
    } catch (error) {
      await queryClient.invalidateQueries({ queryKey: listKey });
      say(error instanceof Error ? error.message : "The import could not be discarded.");
    }
  };
  return (
    <Button
      size="sm"
      variant="ghost"
      touch
      aria-label={`Discard ${item.file_name}`}
      // Where an applied import's Undo sits: under the line on a phone, at the row's end beside it.
      className="self-start max-md:-ml-2.5 md:self-auto"
      onClick={() => void discard()}
    >
      Discard
    </Button>
  );
}
