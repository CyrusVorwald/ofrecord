import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextField, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { focusShown, useFocusOn } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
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
  policy: "No requirement can cite it.",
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
 * keeps a draft, it asks first, in place, as Attio warns that the draft will be replaced.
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
  const focusOn = useFocusOn();
  if (!editable) return { action: null, confirm: null };
  return {
    action: (
      <Button
        id="edit-from-version"
        variant="outline"
        touch
        aria-expanded={asking || undefined}
        // Until the kept draft is read, a press could replace it without asking (review nit).
        disabled={read.isPending}
        onClick={() => {
          if (!keepsDraft(kept)) return open({ restore: number });
          setAsking(true);
          focusOn("replace-draft-cancel");
        }}
      >
        Edit from this version
      </Button>
    ),
    confirm: asking && (
      <InlineConfirm
        text={`Your draft will be replaced with version ${number}. Its unsaved changes will be lost.`}
        action="Replace draft"
        cancelId="replace-draft-cancel"
        onConfirm={() => open({ restore: number, asked: true })}
        onCancel={() => {
          setAsking(false);
          focusOn("edit-from-version");
        }}
      />
    ),
  };
}

/**
 * The header's More menu of a definition's page and what it opens under the heading (AU-4): Rename
 * in place, Duplicate (a process) as a short form, and Archive at once with Undo; once archived, a
 * line that says since when and what it stops, with Restore. `duplicated` opens the copy.
 */
export function useDefinitionLifecycle({
  kind,
  row,
  projectId,
  editable,
  duplicated,
}: {
  kind: DefinitionKind;
  row: DefinitionHeader;
  projectId: string;
  editable: boolean;
  duplicated?: (slug: string) => Promise<unknown>;
}): { menu: ReactNode; panel: ReactNode } {
  const [opened, setOpened] = useState<"rename" | "duplicate" | null>(null);
  const { input, invalidates } = target(kind, row.id, projectId);
  const archive = useUndoableWrite(`archive-${kind}`, {
    invalidates,
    undo: () => ({
      title: `Archived ${row.name}`,
      revert: (send) => send(`restore-${kind}`, input as never),
    }),
  });
  const restore = useWrite(`restore-${kind}`, { invalidates });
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
                pending={restore.isPending}
                onClick={() => restore.mutate(input as never)}
              >
                Restore
              </CommandButton>
            )}
            {restore.error && <ErrorMessage error={restore.error} />}
          </div>
        )}
        {editable && opened === "rename" && (
          <RenameForm kind={kind} row={row} projectId={projectId} onClose={close} />
        )}
        {editable && opened === "duplicate" && duplicated && (
          <DuplicateForm row={row} projectId={projectId} onClose={close} onDone={duplicated} />
        )}
      </>
    ),
  };
}

/** The name in place, with Save, and Cancel or Escape; renamed, a toast with Undo names it as it was. */
function RenameForm({
  kind,
  row,
  projectId,
  onClose,
}: {
  kind: DefinitionKind;
  row: DefinitionHeader;
  projectId: string;
  onClose: () => void;
}) {
  const { input, invalidates } = target(kind, row.id, projectId);
  const rename = useUndoableWrite(`rename-${kind}`, {
    invalidates,
    undo: (sent) => ({
      title: `Renamed ${row.name} to ${(sent as { name: string }).name}`,
      revert: (send) => send(`rename-${kind}`, { ...input, name: row.name } as never),
    }),
  });
  const { problems, unshown } = useProblems(rename.error, [["name", "definition-name"]]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "");
    rename.mutate({ ...input, name } as never, { onSuccess: onClose });
  };
  return (
    <form
      noValidate
      aria-label={`Rename ${row.name}`}
      className="flex flex-col gap-2 md:flex-row md:items-end"
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <TextField
        id="definition-name"
        name="name"
        label="Name"
        defaultValue={row.name}
        problem={problems.name}
        autoFocus
      />
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={rename.isPending}>
          Save
        </CommandButton>
        <Button variant="ghost" touch onClick={onClose}>
          Cancel
        </Button>
      </div>
      {unshown && <ErrorMessage error={unshown} />}
    </form>
  );
}

/**
 * A copy of a process (AU-4): its name, "Copy of" the source's, and its slug, which follows the name
 * until edited, as New process's does; the server checks both and answers every problem at once.
 */
function DuplicateForm({
  row,
  projectId,
  onClose,
  onDone,
}: {
  row: DefinitionHeader;
  projectId: string;
  onClose: () => void;
  onDone: (slug: string) => Promise<unknown>;
}) {
  const duplicate = useWrite("duplicate-process", {
    invalidates: [keys.lists("processes", { project_id: projectId })],
  });
  // Each field's problem from the last refused send, until that field changes.
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  const [slugEdited, setSlugEdited] = useState(false);
  const form = useForm({
    defaultValues: { name: `Copy of ${row.name}`, slug: `${row.slug}-copy` },
    listeners: {
      onChange: ({ fieldApi }) => setEdited((was) => new Set(was).add(fieldApi.name)),
    },
    onSubmit: ({ value }) =>
      duplicate.mutate(
        { project_id: projectId, process_id: row.id, name: value.name, slug: value.slug },
        {
          onSuccess: (copy) => void onDone(copy.slug),
          onError: (error) => {
            setEdited(new Set());
            const first = (["name", "slug"] as const).find((p) => problemAt(error, p));
            if (first) focusShown(document.getElementById(`duplicate-${first}`));
          },
        },
      ),
  });
  const problem = (path: "name" | "slug") =>
    edited.has(path) ? undefined : problemAt(duplicate.error, path);
  const unshown =
    duplicate.error && !problemAt(duplicate.error, "name") && !problemAt(duplicate.error, "slug")
      ? duplicate.error
      : null;
  return (
    <form
      noValidate
      aria-label={`Duplicate ${row.name}`}
      className="flex flex-col gap-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <div className="flex flex-col gap-3 md:flex-row">
        <form.Field name="name">
          {(field) => (
            <TextField
              id="duplicate-name"
              label="Name"
              value={field.state.value}
              problem={problem("name")}
              autoFocus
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
              problem={problem("slug")}
              onChange={(event) => {
                setSlugEdited(true);
                field.handleChange(event.target.value);
              }}
            />
          )}
        </form.Field>
      </div>
      <p className="text-xs text-muted-foreground">
        A new process for the same object, its first version a copy of the current one. No case
        moves to it.
      </p>
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={duplicate.isPending}>
          Duplicate
        </CommandButton>
        <Button variant="ghost" touch onClick={onClose}>
          Cancel
        </Button>
      </div>
      {unshown && <ErrorMessage error={unshown} />}
    </form>
  );
}
