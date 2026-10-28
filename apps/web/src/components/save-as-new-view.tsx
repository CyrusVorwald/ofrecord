import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { type ComponentProps, useId, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { TextField } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";

/** Who a View saved shared is for, as the save form and the View's menu name them. */
export const everyoneIn = (project: string) => `Everyone in ${project}`;

/**
 * Save as new view, in a records list's views bar and the case list's: the name asked beside its
 * control, a sheet on a phone, so Escape cancels and nothing in the bar is cut off or moved (wave
 * 7, inline-reveal phases 3 and 4); a name left empty is said at the field, the one problem the
 * browser knows before sending (IN-4). Open by its button, or by `open` where the palette asks.
 *
 * The name starts as `draft`, what the list's filter says it is, selected so typing replaces it,
 * as Linear drafts a new view's name from its filter; and, where the reader may share Views
 * (`shareTo`, the Project's name), who sees it is asked in the same form (RL-8). A save that
 * returns a promise, one shared, waits for the server's answer with its act saying so, and a
 * refusal stays in the form; one that does not closes at once, its View already the list's.
 */
export function SaveAsNewView({
  onSave,
  open,
  onOpenChange,
  triggerProps,
  draft = "",
  shareTo,
  label = "Save as new view",
}: {
  /** Saves the View; a promise, for a View saved shared, is waited on (FB-2). */
  onSave: (name: string, shared: boolean) => unknown;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The button's own state, as offline's disabled and its reason. */
  triggerProps?: ComponentProps<typeof Button>;
  /** The name the form starts with, drafted from the list's filter. */
  draft?: string;
  /** The Project's name, where the reader may share a View with it. */
  shareTo?: string | undefined;
  /** The button's and the form's words: "Save as my view" for a View the reader cannot open. */
  label?: string;
}) {
  const [own, setOwn] = useState(false);
  const naming = open ?? own;
  const setNaming = onOpenChange ?? setOwn;
  const [unnamed, setUnnamed] = useState(false);
  const [refused, setRefused] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  const nameId = useId();
  const visibleId = useId();
  const form = useForm({
    defaultValues: { name: draft, visible: "me" as "me" | "project" },
    onSubmit: async ({ value }) => {
      const name = value.name.trim();
      if (!name) {
        setUnnamed(true);
        document.getElementById(nameId)?.focus();
        return;
      }
      const sent = onSave(name, value.visible === "project");
      if (!(sent instanceof Promise)) return close();
      setPending(true);
      try {
        await sent;
        close();
      } catch (error) {
        setRefused(error instanceof Error ? error : new Error("The view could not be saved."));
      } finally {
        setPending(false);
      }
    },
  });
  function close() {
    setNaming(false);
  }
  return (
    <AnchoredForm
      open={naming}
      onOpenChange={(next) => {
        setUnnamed(false);
        setRefused(null);
        // Each opening starts from the list's own draft.
        if (next) form.reset({ name: draft, visible: "me" });
        setNaming(next);
      }}
      trigger={
        <Button variant="ghost" size="sm" touch {...triggerProps}>
          {label}
        </Button>
      }
      title={label}
      act="Save view"
      pending={pending}
      error={refused}
      form={form}
      initialFocus={() => {
        const field = document.getElementById(nameId) as HTMLInputElement | null;
        // Typing replaces the drafted name; an arrow key keeps it.
        field?.select();
        return field;
      }}
    >
      <form.Field name="name">
        {(field) => (
          <ViewName
            id={nameId}
            value={field.state.value}
            unnamed={unnamed}
            onChange={(name) => {
              setUnnamed(false);
              field.handleChange(name);
            }}
          />
        )}
      </form.Field>
      {shareTo && (
        <form.Field name="visible">
          {(field) => (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-medium">Visible to</legend>
              {(
                [
                  ["me", "Only me"],
                  ["project", everyoneIn(shareTo)],
                ] as const
              ).map(([value, words]) => (
                <RadioChoice
                  key={value}
                  id={`${visibleId}-${value}`}
                  name={visibleId}
                  label={words}
                  checked={field.state.value === value}
                  onChange={() => field.handleChange(value)}
                />
              ))}
            </fieldset>
          )}
        </form.Field>
      )}
    </AnchoredForm>
  );
}

/** A View's name field, which says at itself when it is left empty: the save form's and Rename's. */
export function ViewName({
  id,
  value,
  unnamed,
  onChange,
}: {
  id: string;
  value: string;
  /** Sent empty, which the field says. */
  unnamed: boolean;
  onChange: (name: string) => void;
}) {
  return (
    <TextField
      id={id}
      name="name"
      label="Name"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      problem={unnamed ? "Name the view to save it." : undefined}
    />
  );
}
