import type { CaseDetail, Check, FormSchema, Issue } from "@ofrecord/schemas";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useHeldSubmit } from "@/lib/held";
import { fieldOfForm, formValues, type SavedTo, useStartPreview } from "@/lib/intake";
import { useLiveChecks } from "@/lib/live-checks";
import { useOnline } from "@/lib/online";
import { SEND_KEYS, SendKeyHint, sendKeys } from "@/lib/send-keys";
import { CheckList } from "./check-list";
import { HeldChecks } from "./held-checks";

const OFFLINE = "You are offline. Starting a case needs a connection.";

/**
 * A process's intake form, read on submit and sent as `start-case`. The server alone checks the
 * values: each problem it names shows at its field until the field is edited, focus goes to the
 * first in the form's order, and the summary by the button says only what no field shows. Cmd or
 * Ctrl with Enter presses the button. The form's `checks` run as it is filled, each concern under
 * the field it is about, and their list stands above the button from the first answer; a Check
 * that holds the start asks for a reason in place, and a start with reasons is sent only once its
 * confirmation shows.
 */
export function IntakeForm({
  project,
  processId,
  schema,
  attributes = [],
  form: formSlug,
  checks = [],
  onStarted,
}: {
  project: { id: string };
  processId: string;
  schema: FormSchema;
  /** The attributes of the process's object, which name the object a record field chooses from. */
  attributes?: readonly SavedTo[] | undefined;
  /** The form's slug, which its Checks are attached to. */
  form?: string | undefined;
  checks?: Check[] | undefined;
  onStarted: (detail: CaseDetail) => Promise<unknown>;
}) {
  const id = useId();
  const online = useOnline();
  const form = useRef<HTMLFormElement>(null);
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
  const [started, setStarted] = useState(false);
  const fields = schema.fields.map((f) => fieldOfForm(f, attributes));
  const live = useLiveChecks({
    projectId: project.id,
    processId,
    form: formSlug ?? "",
    checks,
    fields: schema.fields.map((f) => f.slug),
  });
  // A held Check goes once a field it reads changes or the list finds it clear.
  const held = useHeldSubmit(error, {
    holds: (h) => live.holds(h, command.sent),
  });
  const unshown = issues.filter(
    (i) => !schema.fields.some((f) => at(i, f.slug)) && !held.runOf(i, command.sent),
  );
  const valuesNow = () => formValues(fields, new FormData(form.current ?? undefined));
  const body = () => ({ process_id: processId, intake_values: valuesNow(), ...held.extra() });
  const start = useStartPreview(project.id);
  // The dry run of the body a press now sends; what it refuses beyond a reason's field shows here.
  const shown = start.of(body());
  const dry = shown?.error;
  const unsaid = held.beyond(dry, start.asked);
  const stale = error instanceof ApiError && error.refusal?.code === "check-stale";

  // Once, on arrival: a schema read again is a new object, and not an arrival.
  useEffect(() => focusShown(document.getElementById(`${id}-${schema.fields[0]?.slug}`)), []);
  // A stale start's message stands in place of the list, which is asked for again.
  useEffect(() => {
    if (stale) live.ask(valuesNow(), { again: true });
  }, [error]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (command.isPending || started) return;
    const sent = body();
    // Past a held Check (tier 4), sent only once its confirmation shows; a press before asks.
    if (held.overriding && awaitsConfirmation(start.of(sent), () => start.ask(sent))) return;
    const detail = await command.send(sent);
    if (!detail) return;
    // Pending until the case's page has opened, so the form never shows ready to send again.
    setStarted(true);
    await onStarted(detail);
  };
  // A start's dry run is asked for only while it carries reasons.
  const intent = () => {
    live.ask(valuesNow());
    start.ask(body());
  };
  const sendByKeys = sendKeys(`${id}-send`);
  const change = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    live.onChange(valuesNow(), name.split(".")[0] ?? name);
    if (problems[`intake_values.${name}`] && !cleared.has(name))
      setEdited({ answer: error, slugs: new Set([...cleared, name]) });
  };

  return (
    // The browser's own checks would be a second copy of the server's rules.
    <form
      ref={form}
      noValidate
      onSubmit={submit}
      onKeyDown={sendByKeys}
      onChange={change}
      className="flex max-w-2xl flex-col gap-6"
    >
      <IntakeFields
        schema={schema}
        attributes={attributes}
        idOf={(slug) => `${id}-${slug}`}
        problemOf={(slug) => (cleared.has(slug) ? undefined : problems[`intake_values.${slug}`])}
        notesOf={(slug) => live.runsAt(slug).map((run) => run.requester_sentence ?? "")}
        busyOf={live.pendingAt}
      />
      <div className="flex flex-col gap-2">
        {/* A stale start's message stands until the list asked for again arrives. */}
        {error && issues.length === 0 && !(stale && live.list) && <ErrorMessage error={error} />}
        {unshown.length > 0 && (
          <div role="alert">
            <ul className="ml-4 list-disc text-sm text-destructive">
              {unshown.map((i) => (
                <li key={i.path.join(".")}>{i.message}</li>
              ))}
            </ul>
          </div>
        )}
        {held.held.length > 0 ? (
          <HeldChecks
            id={id}
            submit={held}
            problems={held.problemsOf([error, command.sent], [dry, start.asked])}
          />
        ) : (
          live.list && <CheckList {...live.list} />
        )}
        {live.offline && (
          <p className="text-sm text-muted-foreground">
            You are offline. Checks need a connection.
          </p>
        )}
        <OfflineNote id={`${id}-offline`}>{OFFLINE}</OfflineNote>
        <div className="flex items-center gap-3">
          <CommandButton
            id={`${id}-send`}
            type="submit"
            pending={command.isPending || started}
            aria-describedby={online ? `${id}-confirm` : `${id}-offline`}
            aria-keyshortcuts={SEND_KEYS}
            onFocus={intent}
            onPointerEnter={intent}
            touch
            className="max-md:w-full"
          >
            Start case
          </CommandButton>
          <SendKeyHint className="max-md:hidden" />
        </div>
        <p id={`${id}-confirm`} className="text-sm text-pretty text-muted-foreground empty:hidden">
          {shown?.data?.confirmation}
        </p>
        {unsaid ? <ErrorMessage error={unsaid} /> : null}
      </div>
    </form>
  );
}

/** A form's fields as the new case page draws them, each by its control. */
export const IntakeFields = ({
  schema,
  attributes,
  idOf,
  problemOf = () => undefined,
  notesOf = () => [],
  busyOf = () => false,
}: {
  schema: FormSchema;
  attributes?: readonly SavedTo[] | undefined;
  idOf: (slug: string) => string;
  problemOf?: (slug: string) => string | undefined;
  /** What the form's Checks say under a field. */
  notesOf?: (slug: string) => string[];
  busyOf?: (slug: string) => boolean;
}) => (
  <FieldGroup>
    {schema.fields.map((field) => (
      <ValueControl
        // A control's held value follows its type, so a new type draws a new control.
        key={`${field.slug}:${field.type}`}
        field={fieldOfForm(field, attributes)}
        id={idOf(field.slug)}
        problem={problemOf(field.slug)}
        notes={notesOf(field.slug)}
        busy={busyOf(field.slug)}
      />
    ))}
  </FieldGroup>
);

const at = (issue: Issue, slug: string) =>
  issue.path[0] === "intake_values" && issue.path[1] === slug;
