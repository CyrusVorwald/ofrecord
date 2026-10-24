import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { BookmarkIcon } from "lucide-react";
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check, TextField, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { type AuditSearch, sameDefinition, viewDefinition } from "@/lib/audit-log";
import { uuidv7 } from "@/lib/ids";
import { keys } from "@/lib/keys";
import { type AuditView, auditViewList } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { FormDialog } from "./form-dialog";
import { SettingsForm, useOfflineReason } from "./settings-layout";

const invalidates = [keys.lists("audit-views")];

/**
 * The audit log's saved views (owner, 22 October), as a case list's Views are: a Views menu that
 * opens one, its filters put in the address; Save as view, private or shared with whoever reads the
 * log; and, while one is open, its name, Save changes when the filters differ, and Delete, asked
 * first in place.
 */
export function AuditViews({
  search,
  open,
}: {
  search: AuditSearch;
  /** Puts a view's filters, or none, in the address, with the view's id. */
  open: (definition: Record<string, unknown>, viewId: string | undefined) => void;
}) {
  const views = useQuery(auditViewList).data?.items ?? [];
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const offline = useOfflineReason();
  const current = views.find((v) => v.id === search.view);
  const shown = viewDefinition(search);
  const changed = current && !sameDefinition(current.definition, shown);
  const update = useWrite("update-audit-view", { invalidates });
  const remove = useWrite("delete-audit-view", { invalidates });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" touch />}>
            <BookmarkIcon aria-hidden />
            {current ? current.name : "Views"}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            {views.map((v) => (
              <DropdownMenuItem key={v.id} onClick={() => open(v.definition, v.id)}>
                {v.name}
                {v.is_shared && (
                  <Badge variant="secondary" className="ml-auto">
                    Shared
                  </Badge>
                )}
              </DropdownMenuItem>
            ))}
            {views.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => setSaving(true)}>Save as view</DropdownMenuItem>
            {current && (
              <DropdownMenuItem onClick={() => open({}, undefined)}>
                Close the view
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {current?.may_change && changed && (
          <CommandButton
            size="sm"
            touch
            pending={update.isPending}
            aria-describedby={offline}
            onClick={() =>
              update.mutate(
                { view_id: current.id, definition: shown },
                { onSuccess: () => say(`Saved ${current.name}`) },
              )
            }
          >
            Save changes
          </CommandButton>
        )}
        {current?.may_change && !deleting && (
          <Button variant="ghost" size="sm" touch onClick={() => setDeleting(true)}>
            Delete view
          </Button>
        )}
      </div>
      {update.error && <ErrorMessage error={update.error} />}
      {deleting && current && (
        <InlineConfirm
          text={`Delete the view ${current.name}. Its filters stay shown until you change them.`}
          action="Delete view"
          pending={remove.isPending}
          error={remove.error}
          describedBy={offline}
          onConfirm={() =>
            remove.mutate(
              { view_id: current.id },
              {
                onSuccess: () => {
                  setDeleting(false);
                  say(`Deleted ${current.name}`);
                  open(shown, undefined);
                },
              },
            )
          }
          onCancel={() => {
            remove.reset();
            setDeleting(false);
          }}
        />
      )}
      <FormDialog open={saving} title="Save as view" onClose={() => setSaving(false)}>
        <SaveView
          definition={shown}
          onDone={(made) => {
            setSaving(false);
            if (made) open(made.definition, made.id);
          }}
        />
      </FormDialog>
    </div>
  );
}

/** Save as view: its name and whether every reader of the log sees it, held by TanStack Form. */
function SaveView({
  definition,
  onDone,
}: {
  definition: Record<string, unknown>;
  onDone: (made?: AuditView) => void;
}) {
  const id = useId();
  const create = useWrite("create-audit-view", { invalidates });
  const { problems, unshown } = useProblems(create.error, [["name", `${id}-name`]]);
  const form = useForm({
    defaultValues: { name: "", is_shared: false },
    onSubmit: ({ value }) =>
      create.mutate(
        { id: uuidv7(), name: value.name, definition, is_shared: value.is_shared },
        {
          onSuccess: (made) => {
            say(`Saved the view ${made.name}`);
            onDone(made);
          },
        },
      ),
  });
  return (
    <SettingsForm
      label="Save as view"
      act="Save view"
      pending={create.isPending}
      error={unshown ?? null}
      onSubmit={() => void form.handleSubmit()}
      onCancel={() => onDone()}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.name}
            aria-required
            autoFocus
          />
        )}
      </form.Field>
      <form.Field name="is_shared">
        {(field) => (
          <Check
            id={`${id}-shared`}
            label="Share with everyone who reads the audit log"
            checked={field.state.value}
            onChange={field.handleChange}
          />
        )}
      </form.Field>
    </SettingsForm>
  );
}
