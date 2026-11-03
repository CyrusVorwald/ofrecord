import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { focusShown } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { say } from "@/lib/toasts";
import { keepsDraft, keptDraftList } from "@/lib/version-drafts";
import { useUndoableWrite, useWrite } from "@/lib/writes";

// A process's, form's, or policy's lifecycle on its pages (wave 7, AU-3, AU-4): Edit from this
// version on an earlier version, and the header's More menu with Rename, Duplicate (a process), and
// Archive, or Restore once archived, as Attio's workflow menu holds Duplicate, Archive, and Restore
// workflow and Notion's archived page says so with Unarchive. Archive and rename are soft writes with
// no outside effect, said in a toast with Undo; no case or notice changes.

export type DefinitionKind = "process" | "form" | "policy";

/** The definition a lifecycle write names, as the pages read it. */
export interface DefinitionHeader {
  id: string;
  name: string;
  slug: string;
  archived_at: string | null;
  /** Who archived it, which its line names (review S9). */
  archived_by_actor_id?: string | null | undefined;
}

/** What each kind's archive stops, said under its heading while it is archived. */
const stops: Record<DefinitionKind, string> = {
  process: "No new case starts under it; open cases run on.",
  form: "No process can take it in.",
  policy: "No step can cite it.",
};

/** The input that names the definition to its writes, and the lists they change. */
const target = (kind: DefinitionKind, id: string, projectId: string) =>
  kind === "process"
    ? {
        input: { project_id: projectId, process_id: id },
        invalidates: [keys.lists("processes", { project_id: projectId })],
      }
    : kind === "form"
      ? { input: { form_id: id }, invalidates: [keys.lists("forms")] }
      : { input: { policy_id: id }, invalidates: [keys.lists("policies")] };

/**
 * "Edit from this version" on an earlier version's page (AU-3), to a reader who may save versions:
 * it opens the editor with the version as the draft, based on the current one. While the reader
 * keeps a draft, it asks first, in a dialog, as Attio warns that the draft will be replaced.
 */
export function useEditFromVersion({
  kind,
  id,
  number,
  editable,
  open,
}: {
  kind: DefinitionKind;
  id: string;
  number: number;
  editable: boolean;
  /** Opens the editor at `search`: the version to restore, and whether a kept draft was asked about. */
  open: (search: { restore: number; asked?: true }) => void;
}): { action: ReactNode; confirm: ReactNode } {
  const read = useQuery({ ...keptDraftList(kind, id), enabled: editable });
  const kept = read.data?.items;
  const [asking, setAsking] = useState(false);
  if (!editable) return { action: null, confirm: null };
  return {
    action: (
      <Button
        id="edit-from-version"
        variant="outline"
        touch
        // Until the kept draft is read, a press could replace it without asking (review nit).
        disabled={read.isPending}
        onClick={() => {
          if (!keepsDraft(kept)) return open({ restore: number });
          setAsking(true);
        }}
      >
        Edit from this version
      </Button>
    ),
    confirm: (
      <ConfirmDialog
        open={asking}
        title="Replace your draft?"
        text={`Your draft will be replaced with version ${number}. Its unsaved changes will be lost.`}
        action="Replace draft"
        finalFocus={() => document.getElementById("edit-from-version")}
        onConfirm={() => {
          setAsking(false);
          open({ restore: number, asked: true });
        }}
        onCancel={() => setAsking(false)}
      />
    ),
  };
}

/**
 * The header's More menu of a definition's page and what it opens (AU-4; Layers, not reveals):
 * Rename edits the heading in place at its own size (`heading`, which the page shows in its
 * heading's place), Duplicate (a process) opens a small dialog, and Archive acts at once with
 * Undo; once archived, a line that says since when and what it stops, with Restore. `duplicated`
 * opens the copy; `headingId` is the page heading's id, which a rename gives focus back to.
 */
export function useDefinitionLifecycle({
  kind,
  row,
  projectId,
  editable,
  duplicated,
  headingId,
}: {
  kind: DefinitionKind;
  row: DefinitionHeader;
  projectId: string;
  editable: boolean;
  duplicated?: (slug: string) => Promise<unknown>;
  headingId: string;
}): { menu: ReactNode; panel: ReactNode; heading: ReactNode } {
  const [opened, setOpened] = useState<"rename" | "duplicate" | null>(null);
  // The copy just made, opened as its dialog finishes closing.
  const copied = useRef<string | null>(null);
  const { input, invalidates } = target(kind, row.id, projectId);
  const archive = useUndoableWrite(`archive-${kind}`, {
    invalidates,
    undo: () => ({
      title: `Archived ${row.name}`,
      revert: (send) => send(`restore-${kind}`, input as never),
      key: `${kind}:${row.id}`,
    }),
  });
  // Restored, it says so, in place of the archive's toast and its Undo (clarity critique).
  const restore = useWrite(`restore-${kind}`, {
    invalidates,
    onSuccess: () => say(`Restored ${row.name}`, { key: `${kind}:${row.id}` }),
  });
  const focusMenu = () => focusShown(document.getElementById("definition-more"));
  const close = () => {
    setOpened(null);
    requestAnimationFrame(focusMenu);
  };
  const actions: MenuAction[] = row.archived_at
    ? []
    : [
        { label: "Rename", opens: true, run: () => setOpened("rename") },
        ...(duplicated
          ? [{ label: "Duplicate", opens: true, run: () => setOpened("duplicate") }]
          : []),
        // Soft, and undone from its toast, so not set apart as a removal is.
        { label: "Archive", run: () => archive.mutate(input as never) },
      ];
  return {
    heading: editable && opened === "rename" && (
      <RenameHeading
        kind={kind}
        row={row}
        projectId={projectId}
        onClose={(renamed) => {
          setOpened(null);
          requestAnimationFrame(() =>
            renamed ? focusShown(document.getElementById(headingId)) : focusMenu(),
          );
        }}
      />
    ),
    menu: editable && actions.length > 0 && (
      <ActionsMenu id="definition-more" label={`More actions for ${row.name}`} actions={actions} />
    ),
    panel: (
      <>
        {archive.error && <ErrorMessage error={archive.error} />}
        {row.archived_at && (
          <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p>
              Archived
              {row.archived_by_actor_id && (
                <>
                  {" by "}
                  <ActorName id={row.archived_by_actor_id} />
                </>
              )}{" "}
              on {formatDate(row.archived_at)}. {stops[kind]}
            </p>
            {editable && (
              <CommandButton
                variant="outline"
                size="sm"
                touch
                write={restore}
                showError={false}
                onClick={() => restore.mutate(input as never)}
              >
                Restore
              </CommandButton>
            )}
            {restore.error && <ErrorMessage error={restore.error} />}
          </div>
        )}
        {editable && duplicated && (
          <FormDialog
            open={opened === "duplicate"}
            onOpenChange={(open) => !open && close()}
            // The copy opens once the dialog has finished closing, focus and all; its navigation waits
            // for the dialog's entry to be stepped off (lib/layer-history.ts in packages/ui).
            onOpenChangeComplete={(open) => {
              const slug = copied.current;
              copied.current = null;
              if (!open && slug) void duplicated(slug);
            }}
            title={`Duplicate ${row.name}`}
            size="sm"
            finalFocus={() => (copied.current ? false : document.getElementById("definition-more"))}
          >
            <DuplicateForm
              row={row}
              projectId={projectId}
              onDone={(slug) => {
                copied.current = slug;
                setOpened(null);
              }}
            />
          </FormDialog>
        )}
      </>
    ),
  };
}

/**
 * The heading as a field at the heading's own size (Layers, not reveals), as Linear renames an
 * issue's title where it stands: Enter or leaving it sends what was typed, Escape puts the name
 * back, with no Save or Cancel row; renamed, a toast with Undo names it as it was. The server
 * alone checks it, its problem under the field.
 */
function RenameHeading({
  kind,
  row,
  projectId,
  onClose,
}: {
  kind: DefinitionKind;
  row: DefinitionHeader;
  projectId: string;
  /** Closes the field: `renamed` once the name was sent and taken. */
  onClose: (renamed: boolean) => void;
}) {
  const { input, invalidates } = target(kind, row.id, projectId);
  const rename = useUndoableWrite(`rename-${kind}`, {
    invalidates,
    undo: (sent) => ({
      title: `Renamed ${row.name} to ${(sent as { name: string }).name}`,
      revert: (send) => send(`rename-${kind}`, { ...input, name: row.name } as never),
    }),
  });
  const [typed, setTyped] = useState(row.name);
  const { problems, unshown } = useProblems(rename.error, [["name", "definition-name"]]);
  const send = () => {
    if (rename.isPending) return;
    if (typed === row.name) return onClose(false);
    rename.mutate({ ...input, name: typed } as never, { onSuccess: () => onClose(true) });
  };
  const problem = problems.name;
  return (
    // The problem beside the field, on the heading's own line, so a refusal moves nothing under it
    // (review R2-N4).
    <div className="flex min-w-0 items-center gap-3">
      <label htmlFor="definition-name" className="sr-only">
        Name
      </label>
      <input
        id="definition-name"
        // biome-ignore lint/a11y/noAutofocus: Rename was asked for; the field it opens takes focus.
        autoFocus
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={send}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose(false);
          }
        }}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? "definition-name-error" : undefined}
        className="min-w-0 flex-1 rounded-sm border-0 bg-transparent p-0 text-lg leading-7 font-semibold tracking-tight outline-none ring-2 ring-ring ring-offset-2 ring-offset-background focus-visible:ring-3"
      />
      <div className="max-w-1/2 shrink-0 truncate empty:hidden">
        <FieldProblem id="definition-name" problem={problem} />
        {unshown && <ErrorMessage error={unshown} />}
      </div>
    </div>
  );
}

/**
 * A copy of a process (AU-4): its name, "Copy of" the source's, and its slug, which follows the name
 * until edited, as New process's does; the server checks both and answers every problem at once.
 */
function DuplicateForm({
  row,
  projectId,
  onDone,
}: {
  row: DefinitionHeader;
  projectId: string;
  onDone: (slug: string) => void;
}) {
  const duplicate = useWrite("duplicate-process", {
    invalidates: [keys.lists("processes", { project_id: projectId })],
  });
  const [slugEdited, setSlugEdited] = useState(false);
  const form = useForm({
    defaultValues: { name: `Copy of ${row.name}`, slug: `${row.slug}-copy` },
    onSubmit: ({ value }) =>
      duplicate
        .mutateAsync({
          project_id: projectId,
          process_id: row.id,
          name: value.name,
          slug: value.slug,
        })
        .then((copy) => onDone(copy.slug)),
  });
  const { problems, unshown } = useProblems(duplicate.error, [
    ["name", "duplicate-name"],
    ["slug", "duplicate-slug"],
  ]);
  return (
    <DialogForm
      form={form}
      label={`Duplicate ${row.name}`}
      act="Duplicate"
      pending={duplicate.isPending}
      error={unshown}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id="duplicate-name"
            label="Name"
            value={field.state.value}
            problem={problems.name}
            onChange={(event) => {
              field.handleChange(event.target.value);
              if (!slugEdited) form.setFieldValue("slug", slugOf(event.target.value, "process"));
            }}
          />
        )}
      </form.Field>
      <form.Field name="slug">
        {(field) => (
          <TextField
            id="duplicate-slug"
            label="Slug"
            value={field.state.value}
            problem={problems.slug}
            onChange={(event) => {
              setSlugEdited(true);
              field.handleChange(event.target.value);
            }}
          />
        )}
      </form.Field>
      <p className="text-xs text-muted-foreground">
        A new process for the same object, its first version a copy of the current one. No case
        moves to it.
      </p>
    </DialogForm>
  );
}
