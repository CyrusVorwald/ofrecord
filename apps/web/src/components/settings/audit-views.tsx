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
import { useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { Check, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { type AuditSearch, viewDefinition } from "@/lib/audit-log";
import { uuidv7 } from "@/lib/ids";
import { keys } from "@/lib/keys";
import { sameValue } from "@/lib/same-value";
import { type AuditView, auditViewList } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

const invalidates = [keys.lists("audit-views")];

/**
 * The audit log's saved views (owner, 22 October), as a case list's Views are: a Views menu that
 * opens one, its filters put in the address; Save as view, private or shared with whoever reads the
 * log, in a dialog over the page; and, while one is open, its name, Save changes when the filters
 * differ, and Delete, asked first in a `ConfirmDialog`.
 */
export function AuditViews({
  search,
  open,
}: {
  search: AuditSearch;
  /**
   * Puts a view's filters, or none, in the address, with the view's id; `replace` takes the
   * place of the current entry, as a view saved from its dialog takes the dialog's.
   */
  open: (
    definition: Record<string, unknown>,
    viewId: string | undefined,
    replace?: boolean,
  ) => unknown;
}) {
  const views = useQuery(auditViewList).data?.items ?? [];
  const menuButton = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const offline = useOfflineReason();
  const current = views.find((v) => v.id === search.view);
  const shown = viewDefinition(search);
  const changed = current && !sameValue(current.definition, shown);
  const update = useWrite("update-audit-view", { invalidates });
  const remove = useWrite("delete-audit-view", { invalidates });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button ref={menuButton} variant="outline" size="sm" touch />}
          >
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
            write={update}
            showError={false}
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
        {current?.may_change && (
          // Asked first, in a dialog over the page (review S8).
          <ConfirmDialog
            open={deleting}
            trigger={
              <Button variant="ghost" size="sm" touch>
                Delete view
              </Button>
            }
            onOpen={() => setDeleting(true)}
            title={`Delete the view ${current.name}?`}
            text="Its filters stay shown until you change them."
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
      </div>
      {update.error && <ErrorMessage error={update.error} />}
      {/* Opened from the Views menu, whose trigger takes focus back as it closes. */}
      <FormDialog
        open={saving}
        onOpenChange={setSaving}
        title="Save as view"
        finalFocus={menuButton}
      >
        <SaveView
          definition={shown}
          onDone={async (made) => {
            // The saved view's address takes the dialog's history entry, then the dialog closes,
            // so its closing takes no step back over the address just opened.
            await open(made.definition, made.id, true);
            setSaving(false);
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
  onDone: (made: AuditView) => unknown;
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
    <DialogForm
      form={form}
      label="Save as view"
      act="Save view"
      pending={create.isPending}
      error={unshown}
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
    </DialogForm>
  );
}
