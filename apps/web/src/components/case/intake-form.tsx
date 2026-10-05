import type { CaseDetail, FormSchema, Issue } from "@ofrecord/schemas";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/settings/fields";
import { apple } from "@/components/shell/command-palette";
import { ValueControl } from "@/components/value-control";
import { ApiError } from "@/lib/api";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { fieldOfForm, formValues } from "@/lib/intake";
import { useOnline } from "@/lib/online";

const OFFLINE = "You are offline. Starting a case needs a connection.";

/**
 * A process's intake form, read on submit and sent as `start-case`. The server alone checks the
 * values: each problem it names shows at its field until the field is edited, focus goes to the
 * first in the form's order, and the summary by the button says only what no field shows. Cmd or
 * Ctrl with Enter presses the button.
 */
export function IntakeForm({
  project,
  processId,
  schema,
  onStarted,
}: {
  project: { id: string };
  processId: string;
  schema: FormSchema;
  onStarted: (detail: CaseDetail) => Promise<unknown>;
}) {
  const id = useId();
  const online = useOnline();
  const command = useCommand("start-case", { projectId: project.id });
  const { error } = command;
  const issues = error instanceof ApiError ? (error.issues ?? []) : [];
  // The fields edited since this answer, whose problems no longer show.
  const [edited, setEdited] = useState({ answer: error, slugs: new Set<string>() });
  const cleared = edited.answer === error ? edited.slugs : new Set<string>();
  const { problems } = useProblems(
    error,
    schema.fields.map((f) => [`intake_values.${f.slug}`, `${id}-${f.slug}`]),
  );
  const unshown = issues.filter((i) => !schema.fields.some((f) => at(i, f.slug)));
  const [started, setStarted] = useState(false);

  // Once, on arrival: a schema read again is a new object, and not an arrival.
  useEffect(() => focusShown(document.getElementById(`${id}-${schema.fields[0]?.slug}`)), []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (command.isPending || started) return;
    const values = formValues(schema.fields.map(fieldOfForm), new FormData(event.currentTarget));
    const detail = await command.send({ process_id: processId, intake_values: values });
    if (!detail) return;
    // Pending until the case's page has opened, so the form never shows ready to send again.
    setStarted(true);
    await onStarted(detail);
  };
  const sendByKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // A press, so a disabled button sends nothing.
    document.getElementById(`${id}-send`)?.click();
  };
  const clear = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    if (problems[`intake_values.${name}`] && !cleared.has(name))
      setEdited({ answer: error, slugs: new Set([...cleared, name]) });
  };

  return (
    // The browser's own checks would be a second copy of the server's rules.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={sendByKeys}
      onChange={clear}
      className="flex max-w-2xl flex-col gap-6"
    >
      <IntakeFields
        schema={schema}
        idOf={(slug) => `${id}-${slug}`}
        problemOf={(slug) => (cleared.has(slug) ? undefined : problems[`intake_values.${slug}`])}
      />
      <div className="flex flex-col gap-2">
        {error && issues.length === 0 && <ErrorMessage error={error} />}
        {unshown.length > 0 && (
          <div role="alert">
            <ul className="ml-4 list-disc text-sm text-destructive">
              {unshown.map((i) => (
                <li key={i.path.join(".")}>{i.message}</li>
              ))}
            </ul>
          </div>
        )}
        {!online && (
          <p id={`${id}-offline`} className="text-sm text-muted-foreground">
            {OFFLINE}
          </p>
        )}
        <div className="flex items-center gap-3">
          <CommandButton
            id={`${id}-send`}
            type="submit"
            pending={command.isPending || started}
            disabled={started}
            aria-describedby={online ? undefined : `${id}-offline`}
            aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
            touch
            className="max-md:w-full"
          >
            Start case
          </CommandButton>
          <Kbd aria-hidden className="max-md:hidden">
            {apple ? "⌘ Enter" : "Ctrl Enter"}
          </Kbd>
        </div>
      </div>
    </form>
  );
}

/** A form's fields as the new case page draws them, each by its control. */
export const IntakeFields = ({
  schema,
  idOf,
  problemOf = () => undefined,
}: {
  schema: FormSchema;
  idOf: (slug: string) => string;
  problemOf?: (slug: string) => string | undefined;
}) => (
  <FieldGroup>
    {schema.fields.map((field) => (
      <ValueControl
        // A control's held value follows its type, so a new type draws a new control.
        key={`${field.slug}:${field.type}`}
        field={fieldOfForm(field)}
        id={idOf(field.slug)}
        problem={problemOf(field.slug)}
      />
    ))}
  </FieldGroup>
);

const at = (issue: Issue, slug: string) =>
  issue.path[0] === "intake_values" && issue.path[1] === slug;
